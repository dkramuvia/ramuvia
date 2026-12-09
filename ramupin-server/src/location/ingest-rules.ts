import { distanceM } from '../safe-zones/geo.js';

/**
 * 위치 수신 처리 규칙 (위치수집 최적화 설계서 v1.0 12.2). DB·Redis 없이 판단만 하는 함수들입니다.
 *
 *   1. 기기 + seq 로 중복 확인 → 이미 받은 seq 는 무시 (성공 응답)        → newSeqOnly
 *   2. measuredAt 이 서버 시각보다 5분 넘게 미래면 받은 시각으로 보정·기록   → correctFuture
 *   3. 현재 상태보다 오래된 점은 현재 상태를 덮지 않음 (이력만)              → LocationService.updateCurrent
 *   4. 직전 좌표 대비 속도가 SPEED_OUTLIER 를 넘으면 현재 상태에 반영 안 함  → dropSpeedOutliers
 *   5. 현재 상태 갱신 → 보는 사람에게 즉시 전달                              → LocationService.updateCurrent
 *   6. 체류·이동 구간 생성/종료 — 설계서 18장 8단계에서
 *   7. 조회·제공은 확인자료에 기록 — 이미 있음 (location_access_logs)
 */

/** 폰 시계가 이만큼 빠른 것까지는 그대로 받습니다 */
export const FUTURE_SLACK_MS = 5 * 60_000;
/** 앱이 오프라인 점을 들고 있는 기간과 같습니다 (앱 uploader.ts 의 MAX_AGE_MS) */
export const MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/**
 * 규칙 2. 먼 미래 시각은 받은 시각으로 고칩니다 (예전에는 버렸습니다).
 * 7일보다 오래된 점은 여전히 버립니다 — 저장 칸(월 파티션)이 이미 지워졌을 수 있습니다.
 * 보정한 점끼리 시각이 같아지면 이력 저장에서 하나만 남습니다 (user_id + measured_at).
 */
export function correctFuture<T extends { measuredAt: string }>(points: T[], now = Date.now()): { points: T[]; corrected: number; tooOld: number } {
  let corrected = 0;
  let tooOld = 0;
  const out: T[] = [];
  for (const p of points) {
    const at = Date.parse(p.measuredAt);
    if (at < now - MAX_AGE_MS) {
      tooOld += 1;
      continue;
    }
    if (at > now + FUTURE_SLACK_MS) {
      corrected += 1;
      out.push({ ...p, measuredAt: new Date(now).toISOString() });
      continue;
    }
    out.push(p);
  }
  return { points: out, corrected, tooOld };
}

/**
 * 규칙 1. 이미 받은 seq 를 뺍니다. seq 가 없는 점(옛 앱)은 그대로 둡니다 —
 * 그때는 이력의 (user_id, measured_at) 중복 막기가 대신합니다.
 * 같은 요청 안에 같은 seq 가 두 번 있어도 하나만 남깁니다.
 */
export function newSeqOnly<T extends { seq?: number | null }>(items: T[], seen: (seq: number) => boolean): T[] {
  const inBatch = new Set<number>();
  return items.filter((p) => {
    if (p.seq == null) return true;
    if (seen(p.seq) || inBatch.has(p.seq)) return false;
    inBatch.add(p.seq);
    return true;
  });
}

interface Fix {
  latitude: number;
  longitude: number;
  measuredAt: string;
}

/**
 * 규칙 4. 시간순 점들 가운데 직전(받아 준) 좌표에서 너무 빨리 간 점을 뺍니다.
 * 빠진 점은 현재 상태 후보에서만 빠지고 이력에는 남습니다 (설계서: '현재 상태에 반영하지 않는다').
 * 시각이 같거나 거꾸로면 속도를 알 수 없어 거리만 봅니다 — 1km 넘게 순간이동하면 튄 값으로 봅니다.
 */
export function dropSpeedOutliers<T extends Fix>(prev: Fix | null, sorted: T[], limitKmh: number): T[] {
  const kept: T[] = [];
  let last: Fix | null = prev;
  for (const p of sorted) {
    if (last) {
      const meters = distanceM(last, p);
      const sec = (Date.parse(p.measuredAt) - Date.parse(last.measuredAt)) / 1000;
      const jumped = sec > 0 ? (meters / sec) * 3.6 > limitKmh : meters > 1000;
      if (jumped) continue;
    }
    kept.push(p);
    last = p;
  }
  return kept;
}
