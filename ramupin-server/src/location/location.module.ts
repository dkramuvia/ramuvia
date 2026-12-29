import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, Logger, Module, Post, Query, UseGuards, type OnApplicationShutdown } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { z } from 'zod';

import { AuthGuard, CurrentUser, EngineTokenOk, type AuthUser } from '../auth/auth.guard.js';
import { SessionService } from '../auth/session.service.js';
import { RealtimeModule } from '../chat/chat.gateway.js';
import { PushModule } from '../push/push.module.js';
import { SafeZoneModule } from '../safe-zones/safe-zone.module.js';
import { env } from '../config/env.js';
import type { LocationDatabase } from './location.schema.js';
import { LocationQueue } from './location.queue.js';
import { LOCATION_DB, LocationService } from './location.service.js';
import { LocationWorker } from './location.worker.js';
import { RetentionService } from './retention.service.js';
import { SpeedingService } from './speeding.service.js';
import { correctFuture } from './ingest-rules.js';
import { ENGINE_STATES, LOCATION_EVENTS, MOTION_STATES } from './location-events.js';
import { EngineMetrics, PHONE_STAT_KEYS } from './engine-metrics.js';
import { LiveService } from './live.service.js';
import { staleThresholdSec } from './engine-params.js';

const pointSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  // 시각은 받자마자 UTC(…Z) 한 가지 모양으로 바꿉니다. 서버는 이 값을 **글자로 비교**하는데,
  // +09:00 과 Z 가 섞이면 순서가 뒤집혀 옛 위치가 현재 위치가 됐습니다 (10-12 자동 시험)
  measuredAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s).toISOString()),
  altitude: z.number().nullish(),
  accuracy: z.number().nonnegative().nullish(),
  altitudeAccuracy: z.number().nonnegative().nullish(),
  speed: z.number().nullish(),
  heading: z.number().nullish(),
  provider: z.string().max(20).nullish(),
  satellites: z.number().int().nonnegative().nullish(),
  signalStrength: z.number().nullish(),
  battery: z.number().int().min(0).max(100).nullish(),
  charging: z.boolean().nullish(),
  activity: z.enum(['still', 'walking', 'running', 'bicycle', 'vehicle', 'tilting', 'unknown']).nullish(),
  state: z.enum(['sos', 'geofence', 'low_battery', 'moving', 'still']).nullish(),
  // ↓ 위치수집 설계서 v1.0 8.4 (12-09). 옛 앱은 보내지 않으므로 모두 선택입니다
  /** 기기별로 1씩 느는 일련번호. 같은 seq 는 한 번만 받습니다 (설계서 12.2 규칙 1) */
  seq: z.number().int().nonnegative().nullish(),
  eventType: z.enum(LOCATION_EVENTS).nullish(),
  motionState: z.enum(MOTION_STATES).nullish(),
  engineState: z.enum(ENGINE_STATES).nullish(),
  locationSource: z.string().max(20).nullish(),
});

/** 위치 없는 알림 (생존 신호·공유 꺼짐·권한 바뀜·배터리 부족). 설계서 8.4 의 위치 없는 eventType */
const eventSchema = z.object({
  seq: z.number().int().nonnegative().nullish(),
  eventType: z.enum(LOCATION_EVENTS),
  /** 마지막 유효 좌표를 잰 시각 (생존 신호에 같이 보냄) */
  lastMeasuredAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s).toISOString()).nullish(),
  battery: z.number().int().min(0).max(100).nullish(),
  charging: z.boolean().nullish(),
  motionState: z.enum(MOTION_STATES).nullish(),
  engineState: z.enum(ENGINE_STATES).nullish(),
  permission: z
    .object({
      location: z.enum(['always', 'while_using', 'denied']).nullish(),
      precise: z.boolean().nullish(),
      powerSaving: z.boolean().nullish(),
    })
    .nullish(),
  appVersion: z.string().max(30).nullish(),
  os: z.string().max(40).nullish(),
  /** 폰 엔진 통계 (지난 생존 신호 이후 늘어난 값). 지표 화면에서 씁니다 (설계서 17.1, 9단계) */
  stats: z.record(z.string().max(40), z.number()).nullish(),
});

// 오프라인 동안 쌓인 점을 한 번에 보낼 수 있게 최대 500개. 위치 없는 알림만 보낼 때는 points 가 비어도 됩니다
const uploadBody = z
  .object({
    /** 폰에서 보낸 시각 (설계서 8.4 sentAt). 폰 시계 오차를 볼 때 씁니다 */
    sentAt: z.iso.datetime({ offset: true }).nullish(),
    points: z.array(pointSchema).max(500).default([]),
    events: z.array(eventSchema).max(50).default([]),
  })
  .refine((b) => b.points.length + b.events.length > 0, { message: 'points 나 events 가 하나는 있어야 합니다' });

@Controller('locations')
@UseGuards(AuthGuard)
class LocationController {
  private readonly logger = new Logger('LocationController');

  constructor(
    private readonly location: LocationService,
    private readonly queue: LocationQueue,
    private readonly speeding: SpeedingService,
    private readonly sessions: SessionService,
    private readonly live: LiveService,
    private readonly metrics: EngineMetrics,
  ) {}

  /**
   * 위치 엔진 전용 토큰 (설계서 3.1, 12-09).
   * 안드로이드 위치 엔진은 앱 화면(JS) 없이 백그라운드에서 혼자 위치를 보냅니다. 로그인 토큰은 1시간마다 바뀌고
   * refresh token 은 한 번 쓰면 바뀌어 엔진과 앱이 같이 쓸 수 없으므로, 위치 올리기만 되는 토큰을 따로 줍니다.
   * 로그아웃·다른 기기 로그인이면 가드가 바로 거절합니다 (세션 확인)
   */
  @Post('engine-token')
  async engineToken(@CurrentUser() user: AuthUser) {
    const issued = await this.sessions.issueEngineToken(user.id, user.sessionId);
    return { ...issued, params: await this.location.engineParamsFor(user.id), serverTime: new Date().toISOString() };
  }

  /** 위치 엔진이 6시간마다 다시 받는 파라미터 (설계서 7장 원격 설정) */
  @Get('engine-config')
  @EngineTokenOk()
  async engineConfig(@CurrentUser() user: AuthUser) {
    const params = await this.location.engineParamsFor(user.id);
    return { params, staleThresholdSec: staleThresholdSec(params), serverTime: new Date().toISOString() };
  }

  /** 하루치 체류·이동 구간 (설계서 12.1, 8단계 저장량 확인). 본인 것만 */
  @Get('stays-trips')
  async staysTrips(@CurrentUser() user: AuthUser, @Query('date') date?: string) {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date ?? '') ? date! : new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
    const from = new Date(`${day}T00:00:00+09:00`);
    const to = new Date(from.getTime() + 86_400_000);
    return this.location.staysAndTrips(user.id, from, to);
  }

  /** 앱 → 서버 위치 전송 (배치). 위치 엔진 토큰으로도 받습니다 */
  @Post()
  @EngineTokenOk()
  async upload(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const parsed = uploadBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(z.prettifyError(parsed.error));
    const { points: sent, events: sentEvents } = parsed.data;
    // 보호자 동의 대기 중(보완 4.1)·숨김 모드 "서버에도 안 보내기"(WBS 12.7) 에는 위치를 받지 않습니다
    if (await this.location.refusesLocation(user.id)) return { received: 0, dropped: sent.length, queued: false };

    // 규칙 1: 이미 받은 seq 는 빼고 성공으로 답합니다 (앱 재전송). 세션 = 기기 1대 로그인 (auth.guard)
    const fresh = await this.location.unseenSeq(user.sessionId, sent);
    const events = await this.location.unseenSeq(user.sessionId, sentEvents);
    const duplicates = sent.length - fresh.length + sentEvents.length - events.length;
    // 규칙 2: 먼 미래 시각은 받은 시각으로 고치고 남깁니다. 7일 넘은 점만 버립니다
    const { points, corrected, tooOld } = correctFuture(fresh);
    if (corrected > 0) this.logger.warn(`폰 시계가 5분 넘게 빠름 — 받은 시각으로 고침 user=${user.id} ${corrected}건 sentAt=${parsed.data.sentAt ?? '-'}`);
    // 전부 버려졌어도 200 으로 답합니다. 앱은 이 점들을 다시 보내지 않아야 합니다
    if (points.length === 0 && events.length === 0) return { received: 0, dropped: tooOld, duplicates, queued: false };

    // 현재 위치와 실시간 전달은 지금(메모리 작업), 이력 저장은 큐로 (GPS 보고서 4장).
    // DB 를 기다리지 않으므로 순간적으로 몰려도 앱 응답이 느려지지 않습니다
    await this.location.updateCurrent(user.id, points);
    await this.location.recordContact(user.id, points, events);
    await this.location.noteDevice(user.sessionId, events).catch((error: unknown) => this.logger.warn(`기기 접속 기록 실패: ${String(error)}`));
    await this.queue.enqueue(user.id, points);
    // 처리가 끝난 뒤에 seq 를 받은 것으로 적습니다. 중간에 실패하면 앱이 다시 보내 받을 수 있게
    await this.location.markSeq(user.sessionId, [...sent, ...sentEvents]);

    // 지표 (설계서 17.1): 전송 수·점 수·종류별, 폰 엔진 통계
    const counts: Record<string, number> = { uploads: 1, points: points.length };
    for (const x of [...points, ...events]) if (x.eventType) counts[`ev:${x.eventType}`] = (counts[`ev:${x.eventType}`] ?? 0) + 1;
    for (const e of events) {
      for (const key of PHONE_STAT_KEYS) {
        const n = e.stats?.[key];
        if (typeof n === 'number' && Number.isFinite(n) && n > 0) counts[key] = (counts[key] ?? 0) + n;
      }
    }
    await this.metrics.add(user.id, counts).catch(() => undefined);

    // 보는 사람이 있는지 알려 줍니다 (설계서 4.3 '보는 친구 있음: 즉시 전송', 10장 LIVE 연장·종료)
    const liveEvents = points.filter((p) => p.eventType === 'LIVE').length;
    const live = await this.live.onUpload(user.id, liveEvents);
    return { received: points.length, events: events.length, dropped: tooOld, duplicates, corrected, queued: points.length > 0, ...live };
  }

  /**
   * 과속 경고의 "방금 울렸으니 쉬어라" 기록을 비웁니다 (확인 스크립트용).
   * 개발용 로그인과 같은 스위치로 막습니다 — 운영에서는 꺼져 있습니다.
   */
  @Post('reset-speeding')
  resetSpeeding(@CurrentUser() user: AuthUser) {
    if (!env.DEV_LOGIN_ENABLED) throw new ForbiddenException('개발용 기능이 꺼져 있습니다');
    this.speeding.resetCooldown(user.id);
    return { ok: true };
  }
}

@Module({
  // 보고 있는 친구에게 위치를 즉시 전달하기 위해 (GPS 보고서 4-3)
  // 안심장소 판정은 위치가 저장될 때 함께 합니다 (WBS 9.4)
  imports: [RealtimeModule, SafeZoneModule, PushModule],
  controllers: [LocationController],
  providers: [
    {
      // ★ 위치 DB 연결은 이 모듈 안에만 있습니다 (exports 하지 않음)
      provide: LOCATION_DB,
      useFactory: () =>
        new Kysely<LocationDatabase>({
          dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: env.LOCATION_DATABASE_URL, max: 10 }) }),
        }),
    },
    LocationService,
    LocationQueue,
    LocationWorker,
    SpeedingService,
    RetentionService,
    LiveService,
    EngineMetrics,
  ],
  exports: [LocationService, LiveService, EngineMetrics],
})
export class LocationModule implements OnApplicationShutdown {
  constructor(@Inject(LocationService) private readonly location: LocationService) {}

  async onApplicationShutdown() {
    await this.location.close();
  }
}
