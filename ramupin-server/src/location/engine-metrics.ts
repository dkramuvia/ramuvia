import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';

import { REDIS } from '../redis/redis.module.js';

/**
 * 위치 엔진 지표 (위치수집 설계서 v1.0 1.3·17.1, 9단계).
 *
 * 사용자·날짜(KST)별로 Redis 해시에 셉니다. 2주 지나면 저절로 지워집니다.
 *   uploads      POST /locations 호출 수 (설계서 1.3 '하루 전송 건수 300건 이하')
 *   points       받은 위치 점 수
 *   ev:<종류>     DEPART·MOVE·ARRIVE·HEARTBEAT·LIVE·LOW_BATTERY ...
 *   livePush·liveAcks·liveLatencyMs  LIVE 요청 푸시 수, 응답 수, 응답까지 걸린 시간 합 (1.3 'LIVE 응답 10초 이내')
 *   폰이 생존 신호에 실어 보내는 엔진 통계(stats)도 더합니다: 상태 전환·이동 확인 헛걸림(오판정) 등
 *
 * 같은 날의 전체 순위는 정렬 집합으로 둡니다 (관리자 화면에서 전송이 많은 사람부터).
 */

const KEEP_SEC = 14 * 24 * 60 * 60;
const KST_MS = 9 * 60 * 60_000;

export const kstDay = (ms = Date.now()) => new Date(ms + KST_MS).toISOString().slice(0, 10);
const hashKey = (userId: string, day: string) => `loc:metrics:${userId}:${day}`;
const rankKey = (day: string) => `loc:metrics:rank:${day}`;

/** 폰 엔진 통계 중 받아서 더하는 항목 (그 밖의 이름은 버립니다) */
export const PHONE_STAT_KEYS = ['transitions', 'motionChecks', 'falseMotionChecks', 'departs', 'arrives', 'gpsOnSec', 'queueDrops', 'sendFailures', 'departLatencySec'] as const;

@Injectable()
export class EngineMetrics {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async add(userId: string, counts: Record<string, number>, now = Date.now()): Promise<void> {
    const entries = Object.entries(counts).filter(([, n]) => Number.isFinite(n) && n !== 0);
    if (entries.length === 0) return;
    const day = kstDay(now);
    const pipe = this.redis.pipeline();
    for (const [field, n] of entries) pipe.hincrby(hashKey(userId, day), field, Math.round(n));
    pipe.expire(hashKey(userId, day), KEEP_SEC);
    const uploads = counts.uploads ?? 0;
    if (uploads > 0) {
      pipe.zincrby(rankKey(day), uploads, userId);
      pipe.expire(rankKey(day), KEEP_SEC);
    }
    await pipe.exec();
  }

  /** 한 사람의 최근 며칠 지표 (오늘부터 거꾸로) */
  async forUser(userId: string, days = 7, now = Date.now()): Promise<{ day: string; counts: Record<string, number> }[]> {
    const list = Array.from({ length: days }, (_, i) => kstDay(now - i * 86_400_000));
    const pipe = this.redis.pipeline();
    for (const day of list) pipe.hgetall(hashKey(userId, day));
    const rows = (await pipe.exec()) ?? [];
    return list.map((day, i) => ({ day, counts: toNumbers((rows[i]?.[1] as Record<string, string> | undefined) ?? {}) }));
  }

  /** 그날 전송이 많은 사람 순 */
  async top(day = kstDay(), limit = 50): Promise<{ userId: string; uploads: number }[]> {
    const raw = await this.redis.zrevrange(rankKey(day), 0, limit - 1, 'WITHSCORES');
    const out: { userId: string; uploads: number }[] = [];
    for (let i = 0; i < raw.length; i += 2) out.push({ userId: raw[i], uploads: Number(raw[i + 1]) });
    return out;
  }
}

function toNumbers(raw: Record<string, string>): Record<string, number> {
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Number(v)]));
}
