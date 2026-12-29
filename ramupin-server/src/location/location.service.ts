import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { sql, type Kysely } from 'kysely';

import { ChatGateway } from '../chat/chat.gateway.js';
import { decryptLocation, encryptLocation, encryptOptional, encryptValue, readCoords } from '../common/location-crypto.js';
import { MAIN_DB, type MainDb } from '../database/main-database.module.js';
import { REDIS } from '../redis/redis.module.js';
import type { LocationDatabase } from './location.schema.js';
import { walkStayAnchor } from './stay-anchor.js';
import { resolvePolicy } from '../config/policy.js';
import { engineParams, type EngineParams } from './engine-params.js';
import { dropSpeedOutliers, newSeqOnly } from './ingest-rules.js';
import { OPEN_TRIP_MAX_POINTS, dominantMode, pathDistanceM, simplifyPath, type PathPoint } from './trip-path.js';

export const LOCATION_DB = Symbol('LOCATION_DB');
export type LocationDb = Kysely<LocationDatabase>;

/**
 * 위치를 어떤 서비스로 쓰거나 넘겼는지 (확인자료의 "제공서비스").
 * 화면 이름은 관리자 화면의 ACCESS_PURPOSE_NAMES 에 있습니다
 */
export type AccessPurpose = 'friend_list' | 'journey' | 'nearby' | 'sos' | 'geofence' | 'monitoring';

/** 친구가 직접 위치를 본 것 (피드의 "최근에 내 위치를 본 사람") */
const VIEW_PURPOSES: AccessPurpose[] = ['friend_list', 'journey', 'nearby'];

export interface LocationPointInput {
  latitude: number;
  longitude: number;
  measuredAt: string;
  altitude?: number | null;
  accuracy?: number | null;
  altitudeAccuracy?: number | null;
  /** m/s */
  speed?: number | null;
  heading?: number | null;
  provider?: string | null;
  satellites?: number | null;
  signalStrength?: number | null;
  battery?: number | null;
  /** 충전 중이었는지. 배터리 100% 가 '충전 중'인지 '방금 꽉 찬 채 끊김'인지 구분합니다 */
  charging?: boolean | null;
  /** 걷기·자전거·차량·정지 (WBS 2.3) */
  activity?: string | null;
  state?: string | null;
  /** 위치수집 설계서 v1.0 8.4 (12-09). 옛 앱은 보내지 않습니다 */
  seq?: number | null;
  eventType?: string | null;
  motionState?: string | null;
  engineState?: string | null;
  locationSource?: string | null;
}

/** 위치 없는 알림 (생존 신호 등, 설계서 8.4) */
export interface LocationEventInput {
  seq?: number | null;
  eventType: string;
  lastMeasuredAt?: string | null;
  battery?: number | null;
  charging?: boolean | null;
  motionState?: string | null;
  engineState?: string | null;
  permission?: { location?: string | null; precise?: boolean | null; powerSaving?: boolean | null } | null;
  appVersion?: string | null;
  os?: string | null;
}

/**
 * 마지막 통신 (설계서 11장 생존 신호). 위치가 없어도 '살아 있음' 을 압니다.
 * 4단계(생존 신호·연락 확인 필요)가 이 값으로 '갱신 지연'·'연락 확인 필요' 를 판정합니다
 */
export interface LastContact {
  /** 서버가 받은 시각 */
  at: string;
  eventType: string | null;
  lastMeasuredAt: string | null;
  battery: number | null;
  charging: boolean | null;
  motionState: string | null;
  engineState: string | null;
  permission: LocationEventInput['permission'];
  appVersion: string | null;
  os: string | null;
}

/** 이상징후 판정에 필요한 마지막 상태 (위치 DB 밖으로 나가는 유일한 모양) */
/** 경계·시계 오차에 대비해 이만큼 일찍 가져옵니다 */
const FETCH_MARGIN_MS = 60_000;

/** 감시가 훑을 대상을 정하는 기준. anomaly.rules.ts 의 가장 이른 단계 값을 씁니다 */
export interface StatusThresholds {
  /** 신호 두절 1단계 (분) */
  noSignalMinutes: number;
  /** 위치 고정 1단계 (분) */
  fixedMinutes: number;
  /** 배터리 부족 기준 (%) */
  lowBatteryPercent: number;
}

export interface UserStatusSnapshot {
  userId: string;
  lastMeasuredAt: Date;
  /** 위치든 생존 신호든 마지막 연락 (설계서 11장). 신호 두절은 이것으로 잽니다 */
  lastContactAt: Date;
  /** 새 위치 엔진의 생존 신호 주기(초). 옛 앱은 null */
  engineHeartbeatSec: number | null;
  lastBattery: number | null;
  lastCharging: boolean | null;
  fixedSince: Date;
  batteryZeroSince: Date | null;
  lastLatitude: number;
  lastLongitude: number;
  /** 엔진이 '머무는 중' 으로 체류를 열어 둔 채 끊김 (12-29: A38 이 대표 옆에 앉아 있는데 '위치 신호 확인 안 됨' 으로 울림) */
  engineStationary?: boolean;
}

export interface CurrentLocation {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed: number | null;
  battery: number | null;
  measuredAt: string;
  /** 폰이 이 점에서 '이동 중' 이라고 판단했는지 (11-27, 예전 앱은 속도로만). 친구 지도 배지에 씁니다 */
  moving?: boolean;
  /** 새 위치 엔진: 이동 수단 (WALKING·VEHICLE ...)과 진행 방향 (친구 지도 '이동 중 · 걷기', 예측 이동) */
  motionState?: string;
  heading?: number | null;
}

/**
 * 새 위치 엔진(설계서 3.2)이 보낸 상태로 '이동 중' 을 정합니다. 정지 확인(STOP_CHECK)은 아직 이동 구간입니다.
 * 상태가 없으면(옛 앱) 아무것도 덮지 않습니다
 */
function movingFromEngine(p: LocationPointInput): { moving?: boolean } {
  if (p.engineState === 'MOVING' || p.engineState === 'STOP_CHECK') return { moving: true };
  if (p.engineState === 'STATIONARY' || p.engineState === 'MOTION_CHECK') return { moving: false };
  return {};
}

const currentKey = (userId: string) => `loc:current:${userId}`;
const contactKey = (userId: string) => `loc:contact:${userId}`;
/** 받은 seq 목록 (설계서 12.2 규칙 1). 앱이 점을 들고 있는 7일보다 조금 길게 */
const seqKey = (sessionId: string) => `loc:seq:${sessionId}`;
const SEQ_TTL_SEC = 8 * 24 * 60 * 60;
/** 튀는 값 기준(정책 engine.speedOutlierKmh)을 사람마다 잠깐 기억합니다 — 위치가 올 때마다 DB 를 읽지 않게 */
const PARAMS_CACHE_MS = 5 * 60_000;

/**
 * 위치 데이터의 유일한 출입구.
 * ★ 위치 DB 는 이 서비스만 사용합니다. 다른 모듈은 이 서비스의 함수로만 위치를 다룹니다.
 *   (위치 DB 를 다른 서버로 옮겨도 이 파일 밖은 바뀌지 않게)
 */
@Injectable()
export class LocationService {
  private readonly logger = new Logger(LocationService.name);

  private readonly paramsCache = new Map<string, { at: number; params: EngineParams }>();

  constructor(
    @Inject(LOCATION_DB) private readonly db: LocationDb,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly gateway: ChatGateway,
    // 확인자료의 취득경로(기기 종류)를 읽으려고만 씁니다 (member.devices)
    @Inject(MAIN_DB) private readonly mainDb: MainDb,
  ) {}

  /**
   * 앱이 모아서 보낸 위치 저장.
   * 이 메서드는 **워커가 부릅니다.** 앱 요청은 큐에 넣고 바로 응답합니다 (location.queue.ts).
   */
  async savePoints(userId: string, points: LocationPointInput[]) {
    if (points.length === 0) return { received: 0, saved: 0 };
    const sorted = [...points].sort((a, b) => a.measuredAt.localeCompare(b.measuredAt));

    const results = await this.db
      .insertInto('location.location_points')
      .values(
        sorted.map((p) => ({
          user_id: userId,
          measured_at: p.measuredAt,
          // 위도·경도·고도는 칸마다 암호화해서만 저장합니다 (위치정보법 기술적 보호조치, common/location-crypto.ts)
          latitude_enc: encryptValue(p.latitude),
          longitude_enc: encryptValue(p.longitude),
          altitude_enc: encryptOptional(p.altitude),
          accuracy: p.accuracy ?? null,
          altitude_accuracy: p.altitudeAccuracy ?? null,
          speed: p.speed ?? null,
          heading: p.heading ?? null,
          provider: p.provider ?? null,
          satellites: p.satellites ?? null,
          signal_strength: p.signalStrength ?? null,
          battery: p.battery ?? null,
          charging: p.charging ?? null,
          activity: p.activity ?? null,
          state: p.state ?? null,
        })),
      )
      // 네트워크 재전송으로 같은 점이 두 번 와도 무시
      .onConflict((oc) => oc.columns(['user_id', 'measured_at']).doNothing())
      .execute();

    await this.updateStatus(userId, sorted);
    // 체류·이동 구간 (설계서 12.1·12.2 규칙 6). 새 엔진이 보낸 출발·도착·이동 점만 봅니다
    if (sorted.some((p) => p.eventType)) {
      try {
        await this.updateStaysTrips(userId, sorted);
      } catch (error) {
        // 구간 정리가 실패해도 원본 위치 저장은 끝났습니다
        this.logger.error(`체류·이동 구간 갱신 실패 user=${userId}: ${String(error)}`);
      }
    }

    const saved = results.reduce((sum, r) => sum + Number(r.numInsertedOrUpdatedRows ?? 0), 0);
    return { received: sorted.length, saved };
  }

  /**
   * 받자마자 해야 하는 것 (GPS 보고서 4-2, 4-3).
   *
   * 현재 위치는 Redis 에 바로 덮어쓰고, 보고 있는 친구에게 바로 전달합니다.
   * 이건 메모리 작업이라 빠르고, 늦추면 "실시간 위치"가 아니게 됩니다.
   * 반대로 이력 저장(location_points)은 몇 초 늦어도 아무도 모르므로 큐로 넘깁니다.
   */
  async updateCurrent(userId: string, points: LocationPointInput[]): Promise<void> {
    if (points.length === 0) return;
    const sorted = [...points].sort((a, b) => a.measuredAt.localeCompare(b.measuredAt));
    const prevRaw = await this.redis.get(currentKey(userId));
    const prev = prevRaw ? (JSON.parse(prevRaw) as CurrentLocation) : null;
    // 규칙 4 (설계서 12.2): 직전 좌표에서 너무 빨리 간 점은 현재 위치 후보에서 뺍니다. 이력에는 남습니다 (큐)
    const candidates = dropSpeedOutliers(prev, sorted, await this.speedOutlierKmh(userId));
    if (candidates.length < sorted.length) this.logger.warn(`튀는 좌표 ${sorted.length - candidates.length}건 — 현재 위치에 반영 안 함 user=${userId}`);
    const latest = candidates[candidates.length - 1];
    if (!latest) return;
    const current: CurrentLocation = {
      latitude: latest.latitude,
      longitude: latest.longitude,
      accuracy: latest.accuracy ?? null,
      speed: latest.speed ?? null,
      battery: latest.battery ?? null,
      measuredAt: latest.measuredAt,
      ...(latest.state === 'moving' || latest.state === 'still' ? { moving: latest.state === 'moving' } : {}),
      ...movingFromEngine(latest),
      ...(latest.motionState ? { motionState: latest.motionState } : {}),
      ...(latest.heading != null && latest.heading >= 0 ? { heading: latest.heading } : {}),
    };
    // 규칙 3: 늦게 도착한 옛날 점이 최신 위치를 덮어쓰지 않게 비교
    // 시각으로 비교합니다. 예전에 저장된 값에는 +09:00 모양이 남아 있을 수 있어 글자로 비교하면 틀립니다
    if (!prev || Date.parse(prev.measuredAt) <= Date.parse(current.measuredAt)) {
      await this.redis.set(currentKey(userId), JSON.stringify(current));
    }

    // 지금 이 사람 지도를 보고 있는 친구에게만 즉시 전달.
    // 아무도 안 보면 Redis 갱신까지만 하고 끝냅니다 — 쓸데없는 네트워크를 만들지 않습니다
    if (await this.gateway.hasWatchers(userId)) await this.gateway.emitLocation(userId);
  }

  /** 규칙 1: 이 세션(기기)에서 아직 받지 않은 seq 만 남깁니다 (seq 없는 것은 그대로) */
  async unseenSeq<T extends { seq?: number | null }>(sessionId: string, items: T[]): Promise<T[]> {
    const seqs = items.map((i) => i.seq).filter((n): n is number => n != null);
    if (seqs.length === 0) return items;
    const flags = (await this.redis.smismember(seqKey(sessionId), ...seqs.map(String))) as number[];
    const seen = new Set(seqs.filter((_, i) => flags[i] === 1));
    return newSeqOnly(items, (n) => seen.has(n));
  }

  /** 처리가 끝난 seq 를 적어 둡니다 (설계서 12.2 규칙 1) */
  async markSeq(sessionId: string, items: { seq?: number | null }[]): Promise<void> {
    const seqs = items.map((i) => i.seq).filter((n): n is number => n != null);
    if (seqs.length === 0) return;
    await this.redis.multi().sadd(seqKey(sessionId), ...seqs.map(String)).expire(seqKey(sessionId), SEQ_TTL_SEC).exec();
  }

  /**
   * 마지막 통신을 적습니다 (설계서 11장, 12.3: 생존 신호는 이력에 저장하지 않고 '마지막 통신 시각' 만).
   * 위치 점도 통신이므로 같이 갱신합니다
   */
  async recordContact(userId: string, points: LocationPointInput[], events: LocationEventInput[]): Promise<void> {
    if (points.length === 0 && events.length === 0) return;
    const latestPoint = points.reduce<LocationPointInput | null>((a, p) => (!a || p.measuredAt > a.measuredAt ? p : a), null);
    const lastEvent = events[events.length - 1] ?? null;
    const prevRaw = await this.redis.get(contactKey(userId));
    const prev = prevRaw ? (JSON.parse(prevRaw) as LastContact) : null;
    const lastMeasuredAt = [prev?.lastMeasuredAt, latestPoint?.measuredAt, lastEvent?.lastMeasuredAt]
      .filter((v): v is string => !!v)
      .sort()
      .pop() ?? null;
    const contact: LastContact = {
      at: new Date().toISOString(),
      eventType: lastEvent?.eventType ?? latestPoint?.eventType ?? null,
      lastMeasuredAt,
      battery: lastEvent?.battery ?? latestPoint?.battery ?? prev?.battery ?? null,
      charging: lastEvent?.charging ?? latestPoint?.charging ?? prev?.charging ?? null,
      motionState: lastEvent?.motionState ?? latestPoint?.motionState ?? prev?.motionState ?? null,
      engineState: lastEvent?.engineState ?? latestPoint?.engineState ?? prev?.engineState ?? null,
      permission: lastEvent?.permission ?? prev?.permission ?? null,
      appVersion: lastEvent?.appVersion ?? prev?.appVersion ?? null,
      os: lastEvent?.os ?? prev?.os ?? null,
    };
    await this.redis.set(contactKey(userId), JSON.stringify(contact), 'EX', 30 * 24 * 60 * 60);

    // 이상징후 감시가 읽는 표에도 '마지막 연락' 을 적습니다. 위치 없이 생존 신호만 와도 신호 두절이 아닙니다.
    // 행이 없으면(위치를 한 번도 못 받음) 만들지 않습니다 — 좌표 칸이 비면 안 됩니다
    const fromEngine = [...points, ...events].some((x) => !!x.engineState);
    const heartbeatSec = fromEngine ? (await this.engineParamsFor(userId)).heartbeatIntervalSec : null;
    const battery = lastEvent?.battery ?? null;
    await this.db
      .updateTable('location.user_status')
      .set((eb) => ({
        last_contact_at: new Date(),
        engine_heartbeat_sec: heartbeatSec,
        // 생존 신호에 실린 배터리도 반영합니다 (머무는 동안은 위치 점이 없으므로)
        ...(lastEvent && battery != null && points.length === 0
          ? {
              last_battery: battery,
              last_charging: lastEvent.charging ?? null,
              battery_zero_since: battery === 0 ? eb.fn.coalesce('battery_zero_since', eb.val(new Date())) : eb.val(null),
            }
          : {}),
      }))
      .where('user_id', '=', userId)
      .execute();
  }

  /**
   * 이 세션의 기기에 '마지막 접속'·앱 버전을 적습니다 (10분에 한 번).
   * 전에는 로그인할 때만 적어서, 앱을 업데이트해도 버전이 로그인 당시 값으로 남았습니다
   * (12-29: 대표 폰이 1.0.2·12-02 로 보여 어느 폰에 어떤 버전이 깔렸는지 알 수 없었음)
   */
  async noteDevice(sessionId: string, events: LocationEventInput[]): Promise<void> {
    if (!sessionId) return;
    const appVersion = [...events].reverse().find((e) => e.appVersion)?.appVersion ?? null;
    const first = await this.redis.set(`loc:devseen:${sessionId}`, '1', 'EX', 600, 'NX');
    // 버전이 실린 생존 신호는 10분 안이라도 적습니다 (업데이트 직후 바로 보이게)
    if (!first && !appVersion) return;
    await this.mainDb
      .updateTable('member.devices')
      .set({ last_seen_at: new Date(), ...(appVersion ? { app_version: appVersion.slice(0, 40) } : {}) })
      .where('id', '=', (eb) => eb.selectFrom('member.sessions').select('device_id').where('id', '=', sessionId))
      .execute();
  }

  /** 여러 사람의 마지막 연락 (친구 목록의 '갱신 지연'·'연락 확인 필요', 설계서 11장) */
  async getContacts(userIds: string[]): Promise<Map<string, LastContact>> {
    const result = new Map<string, LastContact>();
    if (userIds.length === 0) return result;
    const values = await this.redis.mget(userIds.map(contactKey));
    values.forEach((value, i) => {
      if (value) result.set(userIds[i], JSON.parse(value) as LastContact);
    });
    return result;
  }

  /** 마지막 통신 (없으면 null). 4단계 생존 신호 판정에서 씁니다 */
  async lastContact(userId: string): Promise<LastContact | null> {
    const raw = await this.redis.get(contactKey(userId));
    return raw ? (JSON.parse(raw) as LastContact) : null;
  }

  private async speedOutlierKmh(userId: string): Promise<number> {
    return (await this.engineParamsFor(userId)).speedOutlierKmh;
  }

  /** 이 사람 등급의 위치 엔진 파라미터 (설계서 7장). 5분 기억합니다 */
  async engineParamsFor(userId: string): Promise<EngineParams> {
    const hit = this.paramsCache.get(userId);
    if (hit && Date.now() - hit.at < PARAMS_CACHE_MS) return hit.params;
    const params = engineParams(await resolvePolicy(this.mainDb, userId));
    if (this.paramsCache.size > 10_000) this.paramsCache.clear();
    this.paramsCache.set(userId, { at: Date.now(), params });
    return params;
  }

  /**
   * 체류·이동 구간 (설계서 12.1, 12.2 규칙 6, 12.3).
   *   DEPART → 열린 체류를 닫고 이동 구간을 엽니다
   *   MOVE·LIVE → 열린 이동 구간에 점을 붙입니다 (너무 길어지면 중간에 줄임)
   *   ARRIVE → 이동 구간을 닫으며 경로를 단순화하고, 그 자리에 체류를 엽니다
   * 생존 신호는 여기 오지 않습니다 (위치 점이 아님, 12.3)
   */
  private async updateStaysTrips(userId: string, sorted: LocationPointInput[]) {
    for (const p of sorted) {
      const at = new Date(p.measuredAt);
      const event = p.eventType;
      if (event === 'DEPART') {
        // 늦게 도착한 묶음은 시각이 체류 시작보다 이를 수 있어, 끝 시각이 시작보다 앞서지 않게 합니다
        await this.db
          .updateTable('location.stays')
          .set((eb) => ({ ended_at: sql<Date>`GREATEST(${eb.ref('started_at')}, ${at})` }))
          .where('user_id', '=', userId)
          .where('ended_at', 'is', null)
          .execute();
        await this.closeTrip(userId, at);
        await this.db
          .insertInto('location.trips')
          .values({ user_id: userId, started_at: at, path_enc: encryptLocation(tripBody([[p.latitude, p.longitude, at.getTime()]], modeCount(p))), mode: null, raw_count: 1, point_count: 1 })
          .onConflict((oc) => oc.column('user_id').where('ended_at', 'is', null).doNothing())
          .execute();
      } else if (event === 'MOVE' || event === 'LIVE') {
        await this.appendTrip(userId, p, at);
      } else if (event === 'ARRIVE') {
        await this.appendTrip(userId, p, at);
        await this.closeTrip(userId, at);
        // 늦게 도착한 묶음은 시각이 체류 시작보다 이를 수 있어, 끝 시각이 시작보다 앞서지 않게 합니다
        await this.db
          .updateTable('location.stays')
          .set((eb) => ({ ended_at: sql<Date>`GREATEST(${eb.ref('started_at')}, ${at})` }))
          .where('user_id', '=', userId)
          .where('ended_at', 'is', null)
          .execute();
        const params = await this.engineParamsFor(userId);
        await this.db
          .insertInto('location.stays')
          .values({ user_id: userId, latitude_enc: encryptValue(p.latitude), longitude_enc: encryptValue(p.longitude), radius_m: Math.max(params.stopRadiusM, Math.round(p.accuracy ?? 0)), started_at: at })
          .execute();
      }
    }
  }

  private async appendTrip(userId: string, p: LocationPointInput, at: Date) {
    const open = await this.db.selectFrom('location.trips').select(['id', 'path_enc', 'raw_count']).where('user_id', '=', userId).where('ended_at', 'is', null).executeTakeFirst();
    if (!open) return;
    const body = decryptLocation<TripBody>(open.path_enc);
    const last = body.p[body.p.length - 1];
    // 늦게 온 옛 점은 붙이지 않습니다 (순서가 뒤집히면 경로가 꼬임)
    if (last && last[2] >= at.getTime()) return;
    body.p.push([p.latitude, p.longitude, at.getTime()]);
    const mode = p.motionState;
    if (mode) body.m[mode] = (body.m[mode] ?? 0) + 1;
    if (body.p.length > OPEN_TRIP_MAX_POINTS) body.p = simplifyPath(body.p);
    await this.db
      .updateTable('location.trips')
      .set({ path_enc: encryptLocation(body), point_count: body.p.length, raw_count: open.raw_count + 1 })
      .where('id', '=', open.id)
      .execute();
  }

  private async closeTrip(userId: string, at: Date) {
    const open = await this.db.selectFrom('location.trips').select(['id', 'path_enc']).where('user_id', '=', userId).where('ended_at', 'is', null).executeTakeFirst();
    if (!open) return;
    const body = decryptLocation<TripBody>(open.path_enc);
    const simplified = simplifyPath(body.p);
    await this.db
      .updateTable('location.trips')
      .set((eb) => ({
        // 끝 시각이 시작보다 앞서지 않게 (늦게 도착한 묶음)
        ended_at: sql<Date>`GREATEST(${eb.ref('started_at')}, ${at})`,
        path_enc: encryptLocation({ ...body, p: simplified }),
        point_count: simplified.length,
        distance_m: Math.round(pathDistanceM(body.p)),
        mode: dominantMode(Object.entries(body.m).flatMap(([m, n]) => Array<string>(n).fill(m))),
      }))
      .where('id', '=', open.id)
      .execute();
  }

  /** 하루치 체류·이동 구간 (확인·관리자용). 좌표는 풀어서 줍니다 */
  async staysAndTrips(userId: string, from: Date, to: Date) {
    const stays = await this.db
      .selectFrom('location.stays')
      .selectAll()
      .where('user_id', '=', userId)
      .where('started_at', '<', to)
      .where((eb) => eb.or([eb('ended_at', 'is', null), eb('ended_at', '>=', from)]))
      .orderBy('started_at')
      .execute();
    const trips = await this.db
      .selectFrom('location.trips')
      .selectAll()
      .where('user_id', '=', userId)
      .where('started_at', '<', to)
      .where((eb) => eb.or([eb('ended_at', 'is', null), eb('ended_at', '>=', from)]))
      .orderBy('started_at')
      .execute();
    return {
      stays: stays.map((s) => ({ ...readCoords(s.latitude_enc, s.longitude_enc), radiusM: s.radius_m, startedAt: s.started_at, endedAt: s.ended_at })),
      trips: trips.map((t) => {
        const body = decryptLocation<TripBody>(t.path_enc);
        return { startedAt: t.started_at, endedAt: t.ended_at, mode: t.mode, distanceM: t.distance_m, rawCount: t.raw_count, path: body.p };
      }),
    };
  }

  /**
   * 이상징후 판정용 마지막 상태 갱신 (docs/anomaly-alerts.md).
   *
   * 감시 배치가 5분마다 전체 사용자를 훑어야 해서, 그때마다 location_points 를 뒤질 수는 없습니다.
   * 위치가 들어올 때 이 한 줄만 갱신해 두고 배치는 이 표만 읽습니다.
   */
  private async updateStatus(userId: string, sorted: LocationPointInput[]) {
    const latest = sorted[sorted.length - 1];
    const measuredAt = new Date(latest.measuredAt);
    const battery = latest.battery ?? null;
    const prev = await this.db
      .selectFrom('location.user_status')
      .selectAll()
      .where('user_id', '=', userId)
      .executeTakeFirst();

    // 늦게 도착한 옛날 점이 최신 상태를 덮어쓰지 않게
    if (prev && prev.last_measured_at >= measuredAt) return;

    // 기준점에서 반경 밖으로 나갔으면 "지금부터 여기 머무는 중"으로 새로 잡습니다.
    // 묶음의 마지막 점만이 아니라 저장된 상태보다 새 점을 모두 봅니다 (stay-anchor.ts 설명)
    const anchor = prev ? readCoords(prev.anchor_latitude_enc, prev.anchor_longitude_enc) : null;
    const fresh = prev ? sorted.filter((p) => new Date(p.measuredAt) > prev.last_measured_at) : sorted;
    const stay = walkStayAnchor(anchor, prev ? prev.fixed_since : null, fresh)!;
    const newAnchor = stay.anchor;

    const batteryZeroSince = battery === 0 ? (prev?.battery_zero_since ?? measuredAt) : null;

    await this.db
      .insertInto('location.user_status')
      .values({
        user_id: userId,
        last_measured_at: measuredAt,
        // 위도·경도는 칸마다 암호화해서만 저장합니다 (common/location-crypto.ts)
        last_latitude_enc: encryptValue(latest.latitude),
        last_longitude_enc: encryptValue(latest.longitude),
        anchor_latitude_enc: encryptValue(newAnchor.latitude),
        anchor_longitude_enc: encryptValue(newAnchor.longitude),
        last_battery: battery,
        last_charging: latest.charging ?? null,
        fixed_since: stay.fixedSince,
        battery_zero_since: batteryZeroSince,
        last_contact_at: new Date(),
        updated_at: new Date(),
      })
      .onConflict((oc) =>
        oc.column('user_id').doUpdateSet((eb) => ({
          last_measured_at: eb.ref('excluded.last_measured_at'),
          last_latitude_enc: eb.ref('excluded.last_latitude_enc'),
          last_longitude_enc: eb.ref('excluded.last_longitude_enc'),
          anchor_latitude_enc: eb.ref('excluded.anchor_latitude_enc'),
          anchor_longitude_enc: eb.ref('excluded.anchor_longitude_enc'),
          last_battery: eb.ref('excluded.last_battery'),
          last_charging: eb.ref('excluded.last_charging'),
          fixed_since: eb.ref('excluded.fixed_since'),
          battery_zero_since: eb.ref('excluded.battery_zero_since'),
          last_contact_at: eb.ref('excluded.last_contact_at'),
          updated_at: eb.ref('excluded.updated_at'),
        })),
      )
      .execute();
  }

  /** 엔진이 '머무는 중' 으로 체류를 열어 둔 사람들 */
  async stayingUsers(userIds: string[]): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await this.db.selectFrom('location.stays').select('user_id').where('ended_at', 'is', null).where('user_id', 'in', userIds).execute();
    return new Set(rows.map((r) => r.user_id));
  }

  /** 여러 사용자의 현재 위치 (Redis) */
  async getCurrent(userIds: string[]): Promise<Map<string, CurrentLocation>> {
    const result = new Map<string, CurrentLocation>();
    if (userIds.length === 0) return result;
    const values = await this.redis.mget(userIds.map(currentKey));
    values.forEach((value, i) => {
      if (value) result.set(userIds[i], JSON.parse(value) as CurrentLocation);
    });
    return result;
  }

  /**
   * 하루치 위치 (이동 기록 화면, WBS 4.5).
   *
   * 하루 최대 1,800건이라 그대로 읽어도 되지만, 화면에 필요한 것은 좌표와 시각뿐이라
   * 그 세 칸만 가져옵니다. 배터리·위성 같은 것까지 끌어오면 전송량이 몇 배가 됩니다.
   */
  async dayPoints(userId: string, from: Date, to: Date) {
    const rows = await this.db
      .selectFrom('location.location_points')
      // 대표 리포트 63: 정확도(m)도 가져와 오차 큰 점을 거리 계산에서 뺍니다 (stay-detection.ts)
      .select(['latitude_enc', 'longitude_enc', 'accuracy', 'measured_at'])
      .where('user_id', '=', userId)
      .where('measured_at', '>=', from)
      .where('measured_at', '<', to)
      .orderBy('measured_at')
      .execute();
    return rows.map((r) => ({ ...readCoords(r.latitude_enc, r.longitude_enc), accuracy: r.accuracy, measured_at: r.measured_at }));
  }

  /**
   * 하루 동선을 체류·이동 구간에서 점으로 되살립니다 (위치수집 설계서 12장, 20장 Q6 — 12-10 대표 결정 원본 7일).
   *
   * 1. 원본 좌표는 7일만 두므로, 그보다 오래된 날의 동선(등급별 15·30일)은 체류·이동 구간으로 그립니다.
   * 2. 새 엔진은 머무는 동안 좌표를 보내지 않아 원본만으로는 머문 곳이 비어 보일 수 있어, 체류는 늘 함께 넣습니다.
   *    체류 하나 = 들어온 시각·나간 시각의 두 점 (stay-detection 은 두 점 사이 시간으로 머묾을 판단합니다).
   * includeTrips: 원본 좌표가 없을 때만 이동 경로 점을 넣습니다 (있으면 원본과 겹침)
   */
  async daySummaryPoints(userId: string, from: Date, to: Date, includeTrips: boolean) {
    const nowMs = Date.now();
    const clamp = (ms: number) => new Date(Math.min(Math.max(ms, from.getTime()), to.getTime(), nowMs));
    const out: { latitude: number; longitude: number; accuracy: number | null; measured_at: Date }[] = [];
    const stays = await this.db
      .selectFrom('location.stays')
      .select(['latitude_enc', 'longitude_enc', 'radius_m', 'started_at', 'ended_at'])
      .where('user_id', '=', userId)
      .where('started_at', '<', to)
      .where((eb) => eb.or([eb('ended_at', 'is', null), eb('ended_at', '>=', from)]))
      .execute();
    for (const st of stays) {
      const c = readCoords(st.latitude_enc, st.longitude_enc);
      const accuracy = Math.min(st.radius_m, 50);
      out.push({ ...c, accuracy, measured_at: clamp(st.started_at.getTime()) });
      out.push({ ...c, accuracy, measured_at: clamp((st.ended_at ?? new Date(nowMs)).getTime()) });
    }
    if (includeTrips) {
      const trips = await this.db
        .selectFrom('location.trips')
        .select(['path_enc'])
        .where('user_id', '=', userId)
        .where('started_at', '<', to)
        .where((eb) => eb.or([eb('ended_at', 'is', null), eb('ended_at', '>=', from)]))
        .execute();
      for (const t of trips) {
        for (const [latitude, longitude, ms] of decryptLocation<TripBody>(t.path_enc).p) {
          if (ms >= from.getTime() && ms < to.getTime()) out.push({ latitude, longitude, accuracy: 10, measured_at: new Date(ms) });
        }
      }
    }
    return out.sort((a, b) => a.measured_at.getTime() - b.measured_at.getTime());
  }

  /**
   * "언제부터 한자리에 있는지" (지도 마커의 "같은 자리에서 1시간 40분", 2026-09-28 디자인).
   *
   * 이상징후 판정에 쓰려고 이미 갱신하고 있던 값(`fixed_since`)을 그대로 씁니다.
   * 50m 밖으로 나가면 서버가 그 시각을 새로 잡으므로(updateStatus), 따로 계산할 것이 없습니다.
   */
  async getStayedSince(userIds: string[]): Promise<Map<string, Date>> {
    const result = new Map<string, Date>();
    if (userIds.length === 0) return result;
    const rows = await this.db
      .selectFrom('location.user_status')
      .select(['user_id', 'fixed_since'])
      .where('user_id', 'in', userIds)
      .execute();
    for (const row of rows) result.set(row.user_id, row.fixed_since);
    return result;
  }

  /** 한 사람의 마지막 상태 (모니터링 상세 화면) */
  async getStatus(userId: string): Promise<UserStatusSnapshot | null> {
    const row = await this.db.selectFrom('location.user_status').selectAll().where('user_id', '=', userId).executeTakeFirst();
    return row ? toSnapshot(row) : null;
  }

  /**
   * 이상징후 감시가 봐야 할 사람만 골라 옵니다 (docs/anomaly-alerts.md).
   *
   * 전에는 user_status 를 통째로 읽었습니다. 10만 대면 버티지만 100만 대면
   * 5분마다 100만 행이라 감당이 안 됩니다 (하루 2.9억 행).
   *
   * 실제로 봐야 하는 사람은 아래 넷 중 하나에 해당하는 소수뿐이라, 인덱스로 걸러냅니다.
   * 조건은 anomaly.rules.ts 의 detect() 가 보는 것과 같습니다 — 한쪽만 바꾸면 안 됩니다.
   *
   * @param extraUserIds 지금 이상징후가 열려 있는 사람. 조건에서 벗어났어도 가져와야
   *                     "다시 움직였으니 해제" 를 판단할 수 있습니다
   */
  async listStatusesToCheck(thresholds: StatusThresholds, extraUserIds: string[] = []): Promise<UserStatusSnapshot[]> {
    // 경계에서 놓치지 않게 조금 일찍 가져옵니다.
    // 판정은 "30분 이상"인데 조회가 "30분 초과"면 정확히 30분인 사람이 빠집니다.
    // 서버와 폰의 시계가 조금 어긋나는 경우도 이 여유가 흡수합니다 (2026-09-22)
    const now = Date.now() + FETCH_MARGIN_MS;
    const rows = await this.db
      .selectFrom('location.user_status')
      .selectAll()
      .where((eb) =>
        eb.or([
          // 신호가 끊긴 지 오래됨. 위치가 없어도 생존 신호가 오면 끊긴 게 아닙니다 (설계서 11장)
          eb('last_contact_at', '<', new Date(now - thresholds.noSignalMinutes * 60_000)),
          // 한자리에 오래 머묾
          eb('fixed_since', '<', new Date(now - thresholds.fixedMinutes * 60_000)),
          // 배터리 0% 가 이어짐
          eb('battery_zero_since', 'is not', null),
          // 배터리가 얼마 안 남음
          eb('last_battery', '<=', thresholds.lowBatteryPercent),
          // 열려 있는 건은 해제 판단을 위해 항상 포함
          ...(extraUserIds.length > 0 ? [eb('user_id', 'in', extraUserIds)] : []),
        ]),
      )
      .execute();
    const snapshots = rows.map(toSnapshot);
    if (snapshots.length > 0) {
      const staying = await this.stayingUsers(snapshots.map((s) => s.userId));
      for (const s of snapshots) s.engineStationary = staying.has(s.userId);
    }
    return snapshots;
  }

  /**
   * 탈퇴한 사용자의 위치를 지웁니다 (WBS 11.2).
   *
   * 위치 DB 는 본 DB 와 다른 데이터베이스라, 사용자 행을 지워도 따라 지워지지 않습니다.
   *
   * `location_access_logs` 는 **지우지 않습니다.** 위치정보 이용·제공 사실 확인자료는
   * 위치정보법상 보관 의무가 있는 자료입니다 (retention.service.ts 설명 참고).
   */
  async deleteUserData(userId: string): Promise<{ points: number }> {
    const points = await this.db.deleteFrom('location.location_points').where('user_id', '=', userId).executeTakeFirst();
    await this.db.deleteFrom('location.user_status').where('user_id', '=', userId).execute();
    await this.db.deleteFrom('location.stays').where('user_id', '=', userId).execute();
    await this.db.deleteFrom('location.trips').where('user_id', '=', userId).execute();
    await this.redis.del(currentKey(userId), contactKey(userId));
    const deleted = Number(points.numDeletedRows ?? 0);
    this.logger.log(`탈퇴 사용자 위치 삭제: ${deleted}건`);
    return { points: deleted };
  }

  /**
   * 최근에 내 위치를 본 사람들 (WBS 9.7 피드).
   *
   * 위치정보법상 남기게 되어 있는 기록을 본인에게 보여 주는 것입니다 —
   * 내 위치를 누가 봤는지는 본인이 알 수 있어야 합니다.
   * 시스템이 본 것(`viewer_user_id` 가 없는 것)은 뺍니다.
   */
  /**
   * 친구별로 내 위치를 얼마나 봤는지 (보완 4.12 위치 공유 중 알림, 스토킹 방지).
   *
   * 친구 목록은 30초마다 다시 받아 그때마다 기록이 남으므로, 기록 건수 그대로가 아니라
   * **10분 단위로 묶어 한 번** 으로 셉니다. "하루 42회 확인" = 지난 24시간에 본 10분 칸 수.
   * 이상 징후: 지난 24시간 횟수가 그 전 3일 하루 평균의 3배 이상이고 5회 이상.
   */
  async viewStats(subjectUserId: string, viewerIds: string[], now = new Date()) {
    const stats = new Map<string, { lastViewedAt: Date | null; viewsToday: number; dailyAverage: number; unusual: boolean }>();
    if (viewerIds.length === 0) return stats;
    const dayAgo = new Date(now.getTime() - 86_400_000);
    const fourDaysAgo = new Date(now.getTime() - 4 * 86_400_000);
    const rows = await sql<{ viewer: string; last_at: Date | null; today: string; before: string }>`
      SELECT viewer_user_id AS viewer,
             max(accessed_at) AS last_at,
             count(DISTINCT date_trunc('hour', accessed_at) + floor(extract(minute FROM accessed_at) / 10) * interval '10 minutes')
               FILTER (WHERE accessed_at >= ${dayAgo}) AS today,
             count(DISTINCT date_trunc('hour', accessed_at) + floor(extract(minute FROM accessed_at) / 10) * interval '10 minutes')
               FILTER (WHERE accessed_at < ${dayAgo}) AS before
      FROM location.location_access_logs
      WHERE subject_user_id = ${subjectUserId}
        AND viewer_user_id = ANY(${viewerIds}::uuid[])
        AND purpose = ANY(${VIEW_PURPOSES}::text[])
        AND accessed_at >= ${fourDaysAgo}
      GROUP BY viewer_user_id
    `.execute(this.db);
    for (const row of rows.rows) {
      const today = Number(row.today);
      const dailyAverage = Number(row.before) / 3;
      stats.set(row.viewer, {
        lastViewedAt: row.last_at ? new Date(row.last_at) : null,
        viewsToday: today,
        dailyAverage: Math.round(dailyAverage * 10) / 10,
        unusual: today >= 5 && today >= dailyAverage * 3,
      });
    }
    return stats;
  }

  /**
   * 위치를 받지 않는 계정인지.
   *   - 보호자 동의를 기다리는 만 14세 미만 (보완 4.1)
   *   - 숨김 모드 "서버에도 안 보내기" 중 (WBS 12.7). 앱도 안 보내지만, 예전 앱·대기열에 남은 점도 받지 않습니다
   */
  async refusesLocation(userId: string, now = new Date()): Promise<boolean> {
    const row = await this.mainDb
      .selectFrom('member.users')
      .select(['status', 'hide_all', 'hide_until', 'hide_scope'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!row) return false;
    if (row.status === 'pending_guardian') return true;
    const hidden = row.hide_all && row.hide_scope === 'off_server' && (!row.hide_until || row.hide_until > now);
    if (!hidden) return false;
    // SOS 를 보낸 지 30분 안이면 숨김과 상관없이 받습니다 (구조하러 가는 사람이 경로를 봐야 함)
    const sos = await this.mainDb
      .selectFrom('member.sos_events')
      .select('id')
      .where('user_id', '=', userId)
      .where('status', '=', 'sent')
      .where('started_at', '>', new Date(now.getTime() - 30 * 60_000))
      .executeTakeFirst();
    return !sos;
  }

  /** 내 위치 기록 내려받기 (보완 4.13 개인정보 센터). 보관 기간 안의 것만 있습니다 */
  async exportHistory(userId: string, limit = 100_000) {
    const rows = await this.db
      .selectFrom('location.location_points')
      .select(['measured_at', 'latitude_enc', 'longitude_enc', 'accuracy', 'speed', 'battery'])
      .where('user_id', '=', userId)
      .orderBy('measured_at')
      .limit(limit)
      .execute();
    return rows.map((r) => ({
      measuredAt: new Date(r.measured_at).toISOString(),
      ...readCoords(r.latitude_enc, r.longitude_enc),
      accuracy: r.accuracy,
      speed: r.speed,
      battery: r.battery,
    }));
  }

  /**
   * 내 위치 기록 지우기 (보완 4.13). from 이후만, null 이면 전부.
   * 지우지 않는 것: 이용·제공 사실 확인자료(법정 보관), 지금 위치 한 줄(user_status, 친구 지도에 쓰임)
   */
  async deleteHistory(userId: string, from: Date | null): Promise<number> {
    const points = await sql`
      DELETE FROM location.location_points WHERE user_id = ${userId} ${from ? sql`AND measured_at >= ${from}` : sql``}
    `.execute(this.db);
    // 체류·이동 구간 (설계서 12장). from 이후에 끝난(또는 진행 중인) 것까지 지웁니다
    const stays = await sql`
      DELETE FROM location.stays WHERE user_id = ${userId} ${from ? sql`AND (ended_at IS NULL OR ended_at >= ${from})` : sql``}
    `.execute(this.db);
    const trips = await sql`
      DELETE FROM location.trips WHERE user_id = ${userId} ${from ? sql`AND (ended_at IS NULL OR ended_at >= ${from})` : sql``}
    `.execute(this.db);
    return Number(points.numAffectedRows ?? 0) + Number(stays.numAffectedRows ?? 0) + Number(trips.numAffectedRows ?? 0);
  }

  /**
   * 최근에 내 위치를 본 사람.
   * 대표 리포트 60: 지도·목록·여정을 열 때마다 기록이 남아 같은 시각 "내 위치를 확인했습니다" 가 3~4개씩 보였습니다.
   * 기록(확인자료)은 법상 남겨야 하므로 그대로 두고, 보여 줄 때만 한 사람당 10분에 한 줄(가장 최근)로 줄입니다
   */
  async recentViewers(userId: string, since: Date, limit: number) {
    const BUCKET_MS = 10 * 60_000;
    const rows = await this.db
      .selectFrom('location.location_access_logs')
      .select(['id', 'viewer_user_id', 'accessed_at'])
      .where('subject_user_id', '=', userId)
      .where('viewer_user_id', 'is not', null)
      .where('viewer_user_id', '!=', userId)
      // 친구가 직접 본 것만. SOS·안심존 알림으로 보낸 것까지 "봤다"고 띄우면 피드가 알림 반복이 됩니다
      .where('purpose', 'in', VIEW_PURPOSES)
      .where('accessed_at', '>=', since)
      .orderBy('accessed_at', 'desc')
      // 줄인 뒤에도 limit 만큼 남도록 넉넉히 가져옵니다
      .limit(limit * 10)
      .execute();
    const seen = new Set<string>();
    const result: { id: string; viewerUserId: string; accessedAt: Date }[] = [];
    for (const r of rows) {
      const bucket = `${r.viewer_user_id}|${Math.floor(r.accessed_at.getTime() / BUCKET_MS)}`;
      if (seen.has(bucket)) continue;
      seen.add(bucket);
      result.push({ id: r.id, viewerUserId: r.viewer_user_id as string, accessedAt: r.accessed_at });
      if (result.length >= limit) break;
    }
    return result;
  }

  /**
   * 위치정보 이용·제공 사실 확인자료 (위치정보법) — 한 사람이 여러 사람의 위치를 봤을 때.
   * 취득경로(대상이 위치를 보낸 앱)를 함께 남깁니다 (위치정보사업 신고 [첨부 2])
   */
  async logAccess(subjectUserIds: string[], viewerUserId: string, purpose: AccessPurpose) {
    if (subjectUserIds.length === 0) return;
    const sources = await this.sourcesOf(subjectUserIds);
    await this.db
      .insertInto('location.location_access_logs')
      .values(subjectUserIds.map((id) => ({ subject_user_id: id, viewer_user_id: viewerUserId, purpose, source: sources.get(id) ?? null })))
      .execute();
  }

  /** 한 사람의 위치를 여러 사람에게 보냈을 때 (SOS 수신인, 안심존 알림 받는 친구) */
  async logProvided(subjectUserId: string, recipientIds: string[], purpose: AccessPurpose) {
    if (recipientIds.length === 0) return;
    const source = (await this.sourcesOf([subjectUserId])).get(subjectUserId) ?? null;
    await this.db
      .insertInto('location.location_access_logs')
      .values(recipientIds.map((id) => ({ subject_user_id: subjectUserId, viewer_user_id: id, purpose, source })))
      .execute();
  }

  /** 관제센터 직원이 위치를 봤을 때 (모니터링 상세·SOS 목록) */
  async logAdminView(subjectUserIds: string[], adminId: string, purpose: AccessPurpose) {
    if (subjectUserIds.length === 0) return;
    const sources = await this.sourcesOf(subjectUserIds);
    await this.db
      .insertInto('location.location_access_logs')
      .values(subjectUserIds.map((id) => ({ subject_user_id: id, viewer_admin_id: adminId, purpose, source: sources.get(id) ?? null })))
      .execute();
  }

  /**
   * 관리자 화면 "위치정보 이용·제공사실 확인자료".
   * subjectUserId 를 주면 그 사람의 위치가 쓰인 기록만, before 를 주면 그 id 보다 오래된 것부터 (더 보기).
   */
  async listAccessLogs(options: { subjectUserId?: string; before?: string; limit: number }) {
    let query = this.db
      .selectFrom('location.location_access_logs')
      .select(['id', 'subject_user_id', 'viewer_user_id', 'viewer_admin_id', 'source', 'purpose', 'accessed_at'])
      .orderBy('id', 'desc')
      .limit(options.limit);
    if (options.subjectUserId) query = query.where('subject_user_id', '=', options.subjectUserId);
    if (options.before) query = query.where('id', '<', options.before);
    return query.execute();
  }

  /**
   * 위치를 받은 기록 (위치정보사업 신고: "이용자의 위치정보를 전송받을 때마다").
   * 앱이 한 번에 보낸 묶음이 같은 received_at 으로 저장되므로 묶음 단위로 보여 줍니다.
   */
  async listCollections(options: { userId?: string; before?: Date; limit: number }) {
    let query = this.db
      .selectFrom('location.location_points')
      .select((eb) => ['user_id', 'received_at', eb.fn.countAll<string>().as('points')])
      .groupBy(['user_id', 'received_at'])
      .orderBy('received_at', 'desc')
      .limit(options.limit);
    if (options.userId) query = query.where('user_id', '=', options.userId);
    if (options.before) query = query.where('received_at', '<', options.before);
    const rows = await query.execute();
    const sources = await this.sourcesOf([...new Set(rows.map((r) => r.user_id))]);
    return rows.map((r) => ({ userId: r.user_id, receivedAt: r.received_at, points: Number(r.points), source: sources.get(r.user_id) ?? null }));
  }

  /** 사용자마다 마지막으로 쓴 기기의 종류 (android / ios) — 취득경로 */
  private async sourcesOf(userIds: string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (userIds.length === 0) return result;
    const rows = await this.mainDb
      .selectFrom('member.devices')
      .select(['user_id', 'platform'])
      .where('user_id', 'in', userIds)
      .orderBy('last_seen_at', 'desc')
      .execute();
    for (const row of rows) if (!result.has(row.user_id)) result.set(row.user_id, row.platform);
    return result;
  }

  async ping() {
    await sql`SELECT 1`.execute(this.db);
  }

  async close() {
    await this.db.destroy().catch((e: unknown) => this.logger.warn(String(e)));
  }
}

/** user_status 한 행 → 감시·화면이 쓰는 모양 */
function toSnapshot(r: {
  user_id: string;
  last_measured_at: Date;
  last_battery: number | null;
  last_charging: boolean | null;
  fixed_since: Date;
  battery_zero_since: Date | null;
  last_contact_at: Date;
  engine_heartbeat_sec: number | null;
  last_latitude_enc: Buffer;
  last_longitude_enc: Buffer;
}): UserStatusSnapshot {
  const last = readCoords(r.last_latitude_enc, r.last_longitude_enc);
  return {
    userId: r.user_id,
    lastMeasuredAt: r.last_measured_at,
    lastContactAt: r.last_contact_at,
    engineHeartbeatSec: r.engine_heartbeat_sec,
    lastBattery: r.last_battery,
    lastCharging: r.last_charging,
    fixedSince: r.fixed_since,
    batteryZeroSince: r.battery_zero_since,
    lastLatitude: last.latitude,
    lastLongitude: last.longitude,
  };
}

/** 이동 구간에 저장하는 몸통: 경로와 이동 수단별 점 개수 */
interface TripBody {
  p: PathPoint[];
  m: Record<string, number>;
}

function tripBody(p: PathPoint[], m: Record<string, number>): TripBody {
  return { p, m };
}

function modeCount(p: LocationPointInput): Record<string, number> {
  return p.motionState ? { [p.motionState]: 1 } : {};
}

