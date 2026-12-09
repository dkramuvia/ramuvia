import { BadRequestException, Body, Controller, ForbiddenException, Inject, Logger, Module, Post, UseGuards, type OnApplicationShutdown } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { z } from 'zod';

import { AuthGuard, CurrentUser, type AuthUser } from '../auth/auth.guard.js';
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
  ) {}

  /** 앱 → 서버 위치 전송 (배치) */
  @Post()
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
    await this.queue.enqueue(user.id, points);
    // 처리가 끝난 뒤에 seq 를 받은 것으로 적습니다. 중간에 실패하면 앱이 다시 보내 받을 수 있게
    await this.location.markSeq(user.sessionId, [...sent, ...sentEvents]);
    return { received: points.length, events: events.length, dropped: tooOld, duplicates, corrected, queued: points.length > 0 };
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
  ],
  exports: [LocationService],
})
export class LocationModule implements OnApplicationShutdown {
  constructor(@Inject(LocationService) private readonly location: LocationService) {}

  async onApplicationShutdown() {
    await this.location.close();
  }
}
