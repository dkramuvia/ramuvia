import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Redis } from 'ioredis';

import { ChatGateway } from '../chat/chat.gateway.js';
import { PushService } from '../push/push.service.js';
import { REDIS } from '../redis/redis.module.js';
import { LocationService } from './location.service.js';
import { EngineMetrics } from './engine-metrics.js';

/**
 * LIVE (실시간 보기) — 위치수집 설계서 v1.0 10장, 5단계.
 *
 *   1. 친구가 지도에서 이 사람을 보기 시작하면(소켓 'watch') 게이트웨이가 알려 줍니다
 *   2. 이 사람 폰에 LIVE 요청 푸시(데이터만, 높은 우선순위)를 보냅니다. 여러 명이 봐도 한 번
 *   3. 폰은 LIVE_INTERVAL 마다 좌표를 즉시 보내고, 서버는 받은 위치 응답에 `watched` 를 실어 줍니다
 *      → 보는 사람이 있으면 폰이 스스로 연장하고, 없으면 바로 끝냅니다 (따로 종료 푸시를 쓰지 않음)
 *   4. 폰은 종료 신호를 못 받아도 LIVE_MAX_DURATION 이 지나면 스스로 끝냅니다
 *
 * 푸시 남용 방지 (10장): 같은 사람에게 최소 1분 간격, 시간당 10회까지.
 * 폰이 응답(LIVE 좌표)을 보내고 있으면 다시 보내지 않습니다.
 *
 * 응답없음 (12-15 대표 결정, 2차 측정 보고서 답변):
 *   - 푸시를 보낸 뒤 60초 안에 폰에서 아무 통신(위치·생존 신호)도 없으면 '응답없음' 입니다
 *   - 친구가 아무도 안 볼 때는 상시 깨우지 않습니다. 대신 통신이 '갱신 지연'(생존 주기 × 2)을 넘기면
 *     이상징후 감시가 확인 푸시(check)를 한 번 보내고, 응답없음이 된 때부터 신호 두절 단계를 셉니다
 */

/** 같은 사람에게 LIVE 요청 푸시를 보내는 최소 간격 */
export const LIVE_PUSH_MIN_GAP_SEC = 60;
/** 시간당 최대 LIVE 요청 푸시 */
export const LIVE_PUSH_MAX_PER_HOUR = 10;

const liveKey = (userId: string) => `loc:live:${userId}`;
const ackKey = (userId: string) => `loc:live:ack:${userId}`;
const requestedKey = (userId: string) => `loc:live:req:${userId}`;
const gapKey = (userId: string) => `loc:live:gap:${userId}`;
const hourKey = (userId: string, hour: number) => `loc:live:hour:${userId}:${hour}`;
/** 답을 기다리는 푸시를 처음 보낸 시각(ms). 폰에서 무엇이든 오면 지웁니다 */
const pendingKey = (userId: string) => `loc:check:pending:${userId}`;
/** 확인 푸시를 너무 자주 보내지 않게 (응답 없는 폰에 5분마다 보내지 않음) */
const checkSentKey = (userId: string) => `loc:check:sent:${userId}`;
/** 지도 열 때 새로고침: 같은 사람이 짧은 사이에 지도를 여러 번 열어도 한 번만 */
const refreshViewerKey = (viewerId: string) => `loc:refresh:viewer:${viewerId}`;
/** 지도 열 때 새로고침: 여러 친구가 동시에 열어도 같은 사람에게는 1분에 한 번만 */
const refreshSentKey = (userId: string) => `loc:refresh:sent:${userId}`;
const refreshHourKey = (userId: string, hour: number) => `loc:refresh:hour:${userId}:${hour}`;

/** 푸시를 보내고 이만큼 지나도 폰에서 아무것도 안 오면 응답없음 (12-15 대표 결정) */
export const NO_RESPONSE_AFTER_MS = 60_000;
/** 응답 없는 폰에 확인 푸시를 다시 보내는 간격 */
export const CHECK_RESEND_SEC = 15 * 60;
/** 지도를 다시 열어도 이 시간 안이면 새로고침 푸시를 또 보내지 않습니다 */
export const REFRESH_VIEWER_GAP_SEC = 30;
/** 같은 사람에게 새로고침 푸시를 보내는 최소 간격 */
export const REFRESH_TARGET_GAP_SEC = 60;
/** 같은 사람에게 시간당 최대 새로고침 푸시 (친구가 많아도 배터리를 지키려고) */
export const REFRESH_MAX_PER_HOUR = 20;
/** 새로고침으로 켜는 LIVE 시간. 첫 위치를 보내면 보는 사람이 없어 바로 끝납니다 */
const REFRESH_DURATION_SEC = 30;

@Injectable()
export class LiveService implements OnModuleInit {
  private readonly logger = new Logger(LiveService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly gateway: ChatGateway,
    private readonly push: PushService,
    private readonly location: LocationService,
    private readonly metrics: EngineMetrics,
  ) {}

  onModuleInit() {
    this.gateway.onWatchChange((targetId, on) => {
      if (!on) return;
      void this.request(targetId).catch((error) => this.logger.warn(`LIVE 요청 실패 user=${targetId}: ${String(error)}`));
    });
    this.gateway.onRefreshRequest((viewerId, targetIds) => {
      void this.refresh(viewerId, targetIds).catch((error) => this.logger.warn(`새로고침 실패 viewer=${viewerId}: ${String(error)}`));
    });
  }

  /**
   * 지도를 열 때 친구 전체를 한 번 깨워 지금 위치를 받습니다 (12-24 대표 결정 '자동 1회 갱신 = 전체 내 친구').
   *
   * 새 엔진은 머무는 동안 위치를 보내지 않아, 지도를 열면 오래된 자리가 보였습니다
   * (12-19 같은 차에 탄 친구가 20km 뒤에 보임). LIVE 요청과 같은 푸시(type 'live', reason 'refresh')라
   * 예전 엔진 앱도 답합니다. 폰은 위치를 한 번 보내고, 보는 사람이 없다는 응답을 받으면 바로 끝냅니다.
   *
   * 응답없음 판정(pending)에는 넣지 않습니다 — 지도를 열 때마다 꺼진 폰이 '응답없음'으로 바뀌면 안 되고,
   * 그 판정은 이상징후 감시의 확인 푸시가 따로 합니다.
   * @returns 푸시를 보낸 친구 수
   */
  async refresh(viewerId: string, targetIds: string[], now = Date.now()): Promise<number> {
    if (targetIds.length === 0) return 0;
    const first = await this.redis.set(refreshViewerKey(viewerId), '1', 'EX', REFRESH_VIEWER_GAP_SEC, 'NX');
    if (first !== 'OK') return 0;
    const acks = await this.redis.mget(targetIds.map(ackKey));
    const hour = Math.floor(now / 3_600_000);
    let pushed = 0;
    for (const [i, targetId] of targetIds.entries()) {
      // 이미 실시간으로 보내는 중이면 깨울 필요가 없습니다
      if (acks[i] !== null) continue;
      const due = await this.redis.set(refreshSentKey(targetId), String(now), 'EX', REFRESH_TARGET_GAP_SEC, 'NX');
      if (due !== 'OK') continue;
      const [[, count]] = (await this.redis.multi().incr(refreshHourKey(targetId, hour)).expire(refreshHourKey(targetId, hour), 3600).exec()) as [[unknown, number], unknown];
      if (count > REFRESH_MAX_PER_HOUR) continue;
      const params = await this.location.engineParamsFor(targetId);
      const sent = await this.push.sendEngineSignal(targetId, { type: 'live', reason: 'refresh', durationSec: String(REFRESH_DURATION_SEC), intervalSec: String(params.liveIntervalSec) });
      if (sent > 0) {
        pushed++;
        await this.metrics.add(targetId, { refreshPush: 1 });
      }
    }
    this.logger.log(`지도 새로고침 viewer=${viewerId} 친구 ${targetIds.length}명 중 ${pushed}명 깨움`);
    return pushed;
  }

  /** 보는 사람이 있음 → LIVE 가 돌고 있지 않으면 요청합니다 */
  async request(targetId: string, now = Date.now()): Promise<boolean> {
    const params = await this.location.engineParamsFor(targetId);
    const [until, ack] = await this.redis.mget(liveKey(targetId), ackKey(targetId));
    // 폰이 LIVE 좌표를 보내는 중이고 아직 넉넉하면 아무것도 안 합니다 (폰이 위치 응답으로 연장)
    if (ack && Number(until ?? 0) - now > params.liveKeepaliveSec * 1000) return false;
    if (!(await this.allowPush(targetId, now))) return false;

    const durationSec = params.liveMaxDurationSec;
    await this.redis.set(liveKey(targetId), String(now + durationSec * 1000), 'PX', durationSec * 1000);
    await this.redis.set(requestedKey(targetId), String(now), 'EX', 600);
    const sent = await this.push.sendEngineSignal(targetId, { type: 'live', durationSec: String(durationSec), intervalSec: String(params.liveIntervalSec) });
    if (sent > 0) await this.redis.set(pendingKey(targetId), String(now), 'NX');
    await this.metrics.add(targetId, { livePush: 1 });
    this.logger.log(`LIVE 요청 user=${targetId} 기기 ${sent}대`);
    return sent > 0;
  }

  /**
   * 확인 푸시: 통신이 끊긴 것 같을 때 폰을 한 번 깨워 봅니다 (이상징후 감시가 부름).
   * 앱은 LIVE 요청과 똑같이 받아 위치·배터리를 바로 보내고, 보는 사람이 없다는 응답을 받으면 곧 끝냅니다.
   * 그래서 예전 엔진 앱(1.0.4~)도 따로 고치지 않아도 답합니다.
   * @returns 푸시를 받은 기기 수. 0 이면 확인할 수 없음 (토큰 없음·너무 자주 보냄)
   */
  async check(targetId: string, now = Date.now()): Promise<number> {
    const due = await this.redis.set(checkSentKey(targetId), String(now), 'EX', CHECK_RESEND_SEC, 'NX');
    if (due !== 'OK') return 0;
    const params = await this.location.engineParamsFor(targetId);
    const sent = await this.push.sendEngineSignal(targetId, { type: 'live', reason: 'check', durationSec: '60', intervalSec: String(params.liveIntervalSec) });
    if (sent > 0) await this.redis.set(pendingKey(targetId), String(now), 'NX');
    await this.metrics.add(targetId, { checkPush: 1 });
    this.logger.log(`확인 푸시 user=${targetId} 기기 ${sent}대`);
    return sent;
  }

  /** 답을 기다리는 푸시가 있는지 (응답없음 전 60초 포함) */
  async pendingSince(userIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (userIds.length === 0) return out;
    const values = await this.redis.mget(userIds.map(pendingKey));
    userIds.forEach((id, i) => {
      const v = Number(values[i] ?? 0);
      if (v > 0) out.set(id, v);
    });
    return out;
  }

  /** 응답없음이 된 시각 (푸시 + 60초). 아직 60초가 안 됐거나 답했으면 없음 */
  async noResponseSince(userIds: string[], now = Date.now()): Promise<Map<string, Date>> {
    const out = new Map<string, Date>();
    for (const [id, requested] of await this.pendingSince(userIds)) {
      if (now - requested >= NO_RESPONSE_AFTER_MS) out.set(id, new Date(requested + NO_RESPONSE_AFTER_MS));
    }
    return out;
  }

  /** 1분 간격·시간당 10회 (설계서 10장 푸시 남용 방지) */
  private async allowPush(targetId: string, now: number): Promise<boolean> {
    const gapOk = await this.redis.set(gapKey(targetId), '1', 'EX', LIVE_PUSH_MIN_GAP_SEC, 'NX');
    if (gapOk !== 'OK') return false;
    const hour = Math.floor(now / 3_600_000);
    const [[, count]] = (await this.redis.multi().incr(hourKey(targetId, hour)).expire(hourKey(targetId, hour), 3600).exec()) as [[unknown, number], unknown];
    if (count > LIVE_PUSH_MAX_PER_HOUR) {
      this.logger.warn(`LIVE 요청 시간당 ${LIVE_PUSH_MAX_PER_HOUR}회 초과 user=${targetId}`);
      return false;
    }
    return true;
  }

  /**
   * 폰이 위치를 보냈을 때. LIVE 좌표가 왔으면 응답한 것으로 적고(첫 응답 시간 측정), 보는 사람이 있으면 연장합니다.
   * @returns 폰에 돌려줄 값: 보는 사람이 있는지, LIVE 를 언제까지 유지할지
   */
  async onUpload(userId: string, liveEvents: number, now = Date.now()): Promise<{ watched: boolean; liveUntil: string | null }> {
    // 무엇이든 왔으면 응답한 것입니다 (응답없음 해제, 다음 확인 푸시도 바로 보낼 수 있게)
    await this.redis.del(pendingKey(userId), checkSentKey(userId));
    const watched = await this.gateway.hasWatchers(userId);
    if (liveEvents > 0) {
      const first = await this.redis.set(ackKey(userId), '1', 'EX', 30, 'GET');
      if (first === null) {
        // 요청 → 첫 LIVE 좌표까지 걸린 시간 (설계서 1.3 'LIVE 응답 10초 이내')
        const requested = Number((await this.redis.get(requestedKey(userId))) ?? 0);
        if (requested > 0 && now - requested < 600_000) await this.metrics.add(userId, { liveAcks: 1, liveLatencyMs: now - requested });
      }
    }
    if (!watched) {
      // LIVE 로 답하던 폰이 '보는 사람 없음'으로 끝나는 것이면 1분 간격 제한도 풉니다.
      // 이 제한은 답이 없는 폰을 계속 깨우지 않으려는 것인데, 지도를 닫았다 1분 안에 다시 열면
      // 제한에 걸려 1~2분 동안 친구가 멈춰 보였습니다 (12-26 검토). 시간당 상한은 그대로입니다
      const keys = liveEvents > 0 ? [liveKey(userId), ackKey(userId), gapKey(userId)] : [liveKey(userId), ackKey(userId)];
      await this.redis.del(...keys);
      return { watched: false, liveUntil: null };
    }
    const params = await this.location.engineParamsFor(userId);
    const until = now + params.liveMaxDurationSec * 1000;
    // 폰이 이미 LIVE 중일 때만 연장합니다 (요청 전이면 request 가 켭니다)
    if (liveEvents > 0) await this.redis.set(liveKey(userId), String(until), 'PX', params.liveMaxDurationSec * 1000);
    return { watched: true, liveUntil: liveEvents > 0 ? new Date(until).toISOString() : null };
  }

  /** 지금 LIVE 중인 사람들 (친구 지도의 '실시간' 배지, 설계서 13장) */
  async liveSet(userIds: string[]): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const values = await this.redis.mget(userIds.map(ackKey));
    return new Set(userIds.filter((_, i) => values[i] !== null));
  }
}
