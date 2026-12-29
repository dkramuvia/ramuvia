import { Inject, Injectable, Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';

import { env } from '../config/env.js';
import { MAIN_DB, type MainDb } from '../database/main-database.module.js';
import { encryptLocation, encryptValue, readCoords } from '../common/location-crypto.js';
import { LOCATION_DB, type LocationDb } from './location.service.js';
import { compactRaw } from './raw-compaction.js';

/**
 * 위치 이력 보관·파기 배치 (WBS 4.3, 위치정보법).
 *
 * 하는 일 세 가지
 *   1. **다음 달 파티션을 미리 만듭니다.** 없으면 달이 바뀌는 순간 위치 저장이 통째로 실패합니다
 *   2. **보관 기간이 지난 달을 통째로 버립니다.** 행을 하나씩 지우지 않고 파티션을 DROP 하므로
 *      몇 억 건이어도 순식간이고 DB 에 부담이 없습니다 (모든 사람 공통 상한, LOCATION_KEEP_MONTHS)
 *   3. **등급별 보관 일수가 지난 기록을 사람별로 지웁니다** (등급 정책, 관리자 화면에서 바꿈)
 *      - rawLocationRetentionDays: 원본 좌표 (12-10 대표 결정 7일). 지우기 전에 머문 곳·이동 구간으로 요약합니다
 *      - locationRetentionDays: 머문 곳·이동 구간 = 동선 보기 기간 (10-26 대표님: 베이직 7일 · 플래티넘 15일 · 트리니티 30일)
 *      정책에 값이 없으면 그 기록은 지우지 않습니다
 *
 * **파기하지 않는 것**
 *   - `location_access_logs` (위치정보 이용·제공 사실 확인자료). 위치정보법상 **보관 의무**가
 *     있는 자료라, 위치 이력과 같은 기준으로 지우면 안 됩니다. 별도 확인 후 다룹니다
 *   - `user_status` — 사용자별 한 줄이라 양이 문제되지 않고, 이상징후 판정에 계속 씁니다
 */

/** 배치 주기. 하루 한 번이면 충분합니다 (파티션은 월 단위) */
const INTERVAL_MS = 24 * 60 * 60_000;
/** 서버가 뜨자마자 한 번 돌리되, 시작 부하와 겹치지 않게 조금 미룹니다 */
const FIRST_RUN_DELAY_MS = 60_000;
/** 사람별로 지울 때 한 번에 묶는 인원. 한 문장이 너무 오래 잠그지 않게 나눕니다 */
const USER_BATCH = 500;
/** 체류·이동 구간 보관 상한 (설계서 12.4). 등급 정책 값이 없는 사람에게 씁니다 */
export const STAY_TRIP_KEEP_DAYS = 30;
/** 원본을 요약할 때 한 사람 몫을 한 번에 읽는 최대 개수 (메모리 보호) */
const COMPACT_MAX_POINTS = 50_000;

@Injectable()
export class RetentionService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RetentionService.name);
  private timer: NodeJS.Timeout | null = null;
  private firstRun: NodeJS.Timeout | null = null;

  constructor(
    @Inject(LOCATION_DB) private readonly db: LocationDb,
    @Inject(MAIN_DB) private readonly mainDb: MainDb,
  ) {}

  onModuleInit() {
    this.firstRun = setTimeout(() => void this.run(), FIRST_RUN_DELAY_MS);
    this.timer = setInterval(() => void this.run(), INTERVAL_MS);
    const keep = env.LOCATION_KEEP_MONTHS;
    this.logger.log(keep > 0 ? `위치 보관 배치 시작 (보관 ${keep}개월)` : '위치 보관 배치 시작 (파기 꺼짐, 파티션만 준비)');
    this.logger.log(keep > 0 ? '등급별 위치 보관 켜짐 (등급 정책 rawLocationRetentionDays·locationRetentionDays)' : '등급별 위치 보관 꺼짐 (개발 환경)');
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
    if (this.firstRun) clearTimeout(this.firstRun);
  }

  /** 한 바퀴. 배치와 테스트에서 부릅니다 */
  async run(): Promise<{ dropped: number; deleted: number }> {
    try {
      await this.ensurePartitions();
      const dropped = await this.dropExpired();
      // 파기를 끈 개발 환경(LOCATION_KEEP_MONTHS=0)에서는 등급별 삭제도 하지 않습니다. 실서버는 등급 정책 값으로만 정합니다
      const deleted = env.LOCATION_KEEP_MONTHS > 0 ? await this.deleteByPlan() : 0;
      if (env.LOCATION_KEEP_MONTHS > 0) await this.deleteOldStaysTrips();
      await this.qualityReport().catch((error: unknown) => this.logger.error(`위치 품질 점검 실패: ${String(error)}`));
      return { dropped, deleted };
    } catch (error) {
      // 하루에 한 번이라 다음 차례까지 시간이 있습니다. 죽지 않고 로그만 남깁니다
      this.logger.error(`위치 보관 배치 실패: ${String(error)}`);
      return { dropped: 0, deleted: 0 };
    }
  }

  /**
   * 하루 한 번 위치 품질 점검 (12-29). 대표가 먼저 발견하기 전에 서버 로그로 찾습니다.
   *   1. 짧은 가짜 이동: 좌표 3개 이하·3분 미만인 이동 (실내에서 위치가 튀어 '잠깐 이동 후 머묾' 으로 잡힌 것)
   *   2. 조용한 체류: 머무는 중인데 2시간 넘게 생존 신호도 없음 (폰이 깊이 잠듦 — A38 12-28)
   * 결과는 사람별 숫자만 남깁니다 (좌표 없음). `docker compose logs api | grep 위치 품질` 로 봅니다
   */
  async qualityReport(now = Date.now()): Promise<{ shortTrips: number; silentStays: number }> {
    const since = new Date(now - 86_400_000);
    const short = await this.db
      .selectFrom('location.trips')
      .select(['user_id', (eb) => eb.fn.countAll<string>().as('n')])
      .where('started_at', '>=', since)
      .where('ended_at', 'is not', null)
      .where('point_count', '<=', 3)
      .where(sql<boolean>`ended_at - started_at < interval '3 minutes'`)
      .groupBy('user_id')
      .execute();
    const silent = await this.db
      .selectFrom('location.stays as s')
      .innerJoin('location.user_status as u', 'u.user_id', 's.user_id')
      .select(['s.user_id', 'u.last_contact_at'])
      .where('s.ended_at', 'is', null)
      .where('u.engine_heartbeat_sec', 'is not', null)
      .where('u.last_contact_at', '<', new Date(now - 2 * 3_600_000))
      .execute();
    let shortTrips = 0;
    for (const r of short) {
      shortTrips += Number(r.n);
      this.logger.warn(`위치 품질: 짧은 이동(좌표 3개 이하·3분 미만) ${r.n}건/24시간 user=${r.user_id}`);
    }
    for (const r of silent) {
      this.logger.warn(`위치 품질: 머무는 중 생존 신호 끊김 ${Math.round((now - r.last_contact_at.getTime()) / 60_000)}분 user=${r.user_id}`);
    }
    this.logger.log(`위치 품질 점검: 짧은 이동 ${shortTrips}건(${short.length}명), 조용한 체류 ${silent.length}명`);
    return { shortTrips, silentStays: silent.length };
  }

  /**
   * 체류·이동 구간은 30일 (위치수집 설계서 12.4, 20장 Q6 — 12-10 대표 확정). 등급 일수가 더 짧으면 deleteByPlan 이 먼저 지웁니다.
   * 진행 중(끝나지 않은) 구간은 남깁니다. 원본 위치(location_points)의 보관 기간은 바꾸지 않습니다
   */
  async deleteOldStaysTrips(now = Date.now()): Promise<number> {
    const before = new Date(now - STAY_TRIP_KEEP_DAYS * 86_400_000);
    const stays = await this.db.deleteFrom('location.stays').where('ended_at', '<', before).executeTakeFirst();
    const trips = await this.db.deleteFrom('location.trips').where('ended_at', '<', before).executeTakeFirst();
    return Number(stays.numDeletedRows ?? 0) + Number(trips.numDeletedRows ?? 0);
  }

  /**
   * 등급별 보관 일수(locationRetentionDays)가 지난 이동 경로와 머문 곳을 지웁니다.
   *
   * 등급 정책 위에 사람별 예외를 덮은 값을 씁니다. 값이 없는 사람은 **지우지 않습니다**
   * (모르는 기준으로 지우는 쪽이 더 위험합니다). 등급을 내리면 그 다음 날 짧은 기준으로 지워집니다.
   *
   * 지우지 않는 것: 이용·제공 사실 확인자료(location_access_logs), SOS 기록·안심존 드나든 기록(본 DB)
   */
  async deleteByPlan(): Promise<number> {
    const rows = await sql<{ id: string; days: number | null; raw_days: number | null }>`
      SELECT u.id,
             COALESCE((o.policy ->> 'locationRetentionDays')::int, (p.policy ->> 'locationRetentionDays')::int) AS days,
             COALESCE((o.policy ->> 'rawLocationRetentionDays')::int, (p.policy ->> 'rawLocationRetentionDays')::int) AS raw_days
      FROM member.users u
      JOIN config.plan_policies p ON p.plan = u.plan
      LEFT JOIN config.user_policy_overrides o ON o.user_id = u.id
      WHERE COALESCE(o.policy ? 'locationRetentionDays', false) OR p.policy ? 'locationRetentionDays'
         OR COALESCE(o.policy ? 'rawLocationRetentionDays', false) OR p.policy ? 'rawLocationRetentionDays'
    `.execute(this.mainDb);

    const valid = (n: number | null) => (n != null && Number.isInteger(n) && n >= 1 ? n : null);
    // 같은 (동선 일수, 원본 일수) 끼리 묶어 한 문장으로 지웁니다
    const groups = new Map<string, { days: number | null; rawDays: number | null; ids: string[] }>();
    for (const row of rows.rows) {
      const days = valid(row.days);
      // 원본은 동선 기간보다 오래 둘 까닭이 없습니다
      const rawDays = valid(row.raw_days) != null && days != null ? Math.min(valid(row.raw_days)!, days) : (valid(row.raw_days) ?? days);
      if (days == null && rawDays == null) continue;
      const key = `${days}|${rawDays}`;
      const g = groups.get(key) ?? { days, rawDays, ids: [] };
      g.ids.push(row.id);
      groups.set(key, g);
    }

    let deleted = 0;
    let compacted = 0;
    for (const { days, rawDays, ids } of groups.values()) {
      for (let i = 0; i < ids.length; i += USER_BATCH) {
        const batch = ids.slice(i, i + USER_BATCH);
        if (rawDays != null) {
          // 동선 기간 안에 있는 지울 원본은 먼저 머문 곳·이동 구간으로 요약합니다 (지난 동선이 사라지지 않게)
          if (days != null && days > rawDays) {
            for (const id of batch) compacted += await this.compactUser(id, days, rawDays);
          }
          const points = await sql`
            DELETE FROM location.location_points
            WHERE user_id = ANY(${batch}::uuid[])
              AND measured_at < now() - make_interval(days => ${rawDays})
          `.execute(this.db);
          deleted += Number(points.numAffectedRows ?? 0);
        }
        if (days != null) {
          // 아직 머무는(이동하는) 중인 것(ended_at 없음)은 지금 상태라 남깁니다
          const stays = await sql`
            DELETE FROM location.stays
            WHERE user_id = ANY(${batch}::uuid[])
              AND ended_at IS NOT NULL
              AND ended_at < now() - make_interval(days => ${days})
          `.execute(this.db);
          const trips = await sql`
            DELETE FROM location.trips
            WHERE user_id = ANY(${batch}::uuid[])
              AND ended_at IS NOT NULL
              AND ended_at < now() - make_interval(days => ${days})
          `.execute(this.db);
          deleted += Number(stays.numAffectedRows ?? 0) + Number(trips.numAffectedRows ?? 0);
        }
      }
    }
    if (compacted > 0) this.logger.log(`지울 원본 좌표를 머문 곳·이동 구간 ${compacted}건으로 요약했습니다`);
    if (deleted > 0) this.logger.warn(`등급별 보관 기간이 지난 위치 ${deleted}건을 지웠습니다`);
    return deleted;
  }

  /**
   * 한 사람의 '곧 지울 원본' (동선 기간 안, 원본 기간 밖)을 머문 곳·이동 구간으로 저장합니다.
   * 같은 시간대에 이미 머문 곳·이동 구간이 있으면(새 엔진이 만든 것, 앞서 요약한 것) 넣지 않습니다. 만든 개수를 돌려줍니다
   */
  async compactUser(userId: string, days: number, rawDays: number, now = Date.now()): Promise<number> {
    const from = new Date(now - days * 86_400_000);
    const to = new Date(now - rawDays * 86_400_000);
    const rows = await this.db
      .selectFrom('location.location_points')
      .select(['latitude_enc', 'longitude_enc', 'accuracy', 'measured_at'])
      .where('user_id', '=', userId)
      .where('measured_at', '>=', from)
      .where('measured_at', '<', to)
      .orderBy('measured_at')
      .limit(COMPACT_MAX_POINTS)
      .execute();
    if (rows.length === 0) return 0;
    const { stays, trips } = compactRaw(
      rows.map((r) => ({ ...readCoords(r.latitude_enc, r.longitude_enc), accuracy: r.accuracy, measuredAt: r.measured_at })),
    );

    const overlaps = async (table: 'location.stays' | 'location.trips', start: Date, end: Date) =>
      !!(await this.db
        .selectFrom(table)
        .select('id')
        .where('user_id', '=', userId)
        .where('started_at', '<=', end)
        .where((eb) => eb.or([eb('ended_at', 'is', null), eb('ended_at', '>=', start)]))
        .executeTakeFirst());

    let made = 0;
    for (const st of stays) {
      if (await overlaps('location.stays', st.startedAt, st.endedAt)) continue;
      await this.db
        .insertInto('location.stays')
        .values({
          user_id: userId,
          latitude_enc: encryptValue(st.latitude),
          longitude_enc: encryptValue(st.longitude),
          radius_m: 50,
          started_at: st.startedAt,
          ended_at: st.endedAt,
        })
        .execute();
      made += 1;
    }
    for (const t of trips) {
      if (await overlaps('location.trips', t.startedAt, t.endedAt)) continue;
      await this.db
        .insertInto('location.trips')
        .values({
          user_id: userId,
          started_at: t.startedAt,
          ended_at: t.endedAt,
          path_enc: encryptLocation({ p: t.path, m: {} }),
          point_count: t.path.length,
          raw_count: t.rawCount,
          distance_m: t.distanceM,
          mode: null,
        })
        .execute();
      made += 1;
    }
    return made;
  }

  /**
   * 이번 달과 다음 달 파티션을 준비합니다.
   * 다음 달 것을 미리 만드는 이유: 달이 바뀌는 자정에 만들면, 그 순간 들어온 위치가 저장에 실패합니다.
   */
  private async ensurePartitions(): Promise<void> {
    await sql`
      SELECT location.ensure_month_partition(now()::date),
             location.ensure_month_partition((now() + interval '1 month')::date)
    `.execute(this.db);
  }

  /**
   * 보관 기간이 지난 달을 버립니다.
   *
   * 되돌릴 수 없는 작업이라, 무엇을 버릴지 **먼저 확인하고 로그로 남긴 뒤** 실행합니다.
   * 0개월로 두면(개발 PC 기본값) 아무것도 지우지 않습니다.
   */
  private async dropExpired(): Promise<number> {
    const keep = env.LOCATION_KEEP_MONTHS;
    if (keep <= 0) return 0;

    const targets = await this.expiredPartitions(keep);
    if (targets.length === 0) return 0;

    // 지우기 전에 무엇을 지우는지 남깁니다. 나중에 "왜 없어졌나" 를 추적할 수 있어야 합니다
    this.logger.warn(`보관 기간(${keep}개월)이 지난 위치를 파기합니다: ${targets.join(', ')}`);

    const result = await sql<{ dropped: number }>`SELECT location.drop_expired_partitions(${keep}) AS dropped`.execute(this.db);
    const dropped = Number(result.rows[0]?.dropped ?? 0);
    this.logger.warn(`위치 파기 완료: ${dropped}개월분`);
    return dropped;
  }

  /** 이번에 버려질 파티션 이름. 미리 확인하고 로그로 남기기 위한 것입니다 */
  async expiredPartitions(keepMonths = env.LOCATION_KEEP_MONTHS): Promise<string[]> {
    if (keepMonths <= 0) return [];
    const result = await sql<{ name: string }>`
      SELECT c.relname AS name
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_class p ON p.oid = i.inhparent
      JOIN pg_namespace n ON n.oid = p.relnamespace
      WHERE n.nspname = 'location'
        AND p.relname = 'location_points'
        AND to_date(right(c.relname, 6), 'YYYYMM')
            < (date_trunc('month', now()) - make_interval(months => ${keepMonths}))::date
      ORDER BY c.relname
    `.execute(this.db);
    return result.rows.map((r) => r.name);
  }
}
