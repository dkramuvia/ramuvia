/**
 * 이동 구간 경로 정리 (위치수집 설계서 v1.0 12.3, 8단계).
 *
 * 이동이 끝나면 경로를 Douglas-Peucker 로 단순화해 꺾이는 지점 위주로 남깁니다.
 * 허용 오차는 설계서 제안 10~20m 중 15m. 처음·끝 점은 항상 남습니다.
 */

/** [위도, 경도, 측정 시각(ms)] */
export type PathPoint = [number, number, number];

export const SIMPLIFY_TOLERANCE_M = 15;
/** 열려 있는 이동 구간이 이보다 많이 쌓이면 중간에 한 번 줄입니다 (몇 시간짜리 운전) */
export const OPEN_TRIP_MAX_POINTS = 2000;

const EARTH_R = 6_371_000;
const RAD = Math.PI / 180;

/** 하버사인 거리(m) — 설계서 8.2 */
export function haversineM(a: PathPoint | { latitude: number; longitude: number }, b: PathPoint | { latitude: number; longitude: number }): number {
  const [lat1, lng1] = Array.isArray(a) ? a : [a.latitude, a.longitude];
  const [lat2, lng2] = Array.isArray(b) ? b : [b.latitude, b.longitude];
  const dLat = (lat2 - lat1) * RAD;
  const dLng = (lng2 - lng1) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 경로 전체 길이(m) */
export function pathDistanceM(path: PathPoint[]): number {
  let sum = 0;
  for (let i = 1; i < path.length; i++) sum += haversineM(path[i - 1], path[i]);
  return sum;
}

/** 점 p 에서 선분 ab 까지 거리(m). 짧은 구간이라 평면 근사 */
function segmentDistanceM(p: PathPoint, a: PathPoint, b: PathPoint): number {
  const cos = Math.cos(a[0] * RAD);
  const x = (lng: number) => (lng - a[1]) * RAD * cos * EARTH_R;
  const y = (lat: number) => (lat - a[0]) * RAD * EARTH_R;
  const px = x(p[1]);
  const py = y(p[0]);
  const bx = x(b[1]);
  const by = y(b[0]);
  const len2 = bx * bx + by * by;
  if (len2 === 0) return Math.hypot(px, py);
  const t = Math.max(0, Math.min(1, (px * bx + py * by) / len2));
  return Math.hypot(px - t * bx, py - t * by);
}

/** Douglas-Peucker. 재귀 대신 스택이라 점이 많아도 안전합니다 */
export function simplifyPath(path: PathPoint[], toleranceM = SIMPLIFY_TOLERANCE_M): PathPoint[] {
  if (path.length <= 2) return [...path];
  const keep = new Uint8Array(path.length);
  keep[0] = 1;
  keep[path.length - 1] = 1;
  const stack: [number, number][] = [[0, path.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    let maxDist = 0;
    let index = -1;
    for (let i = start + 1; i < end; i++) {
      const d = segmentDistanceM(path[i], path[start], path[end]);
      if (d > maxDist) {
        maxDist = d;
        index = i;
      }
    }
    if (index !== -1 && maxDist > toleranceM) {
      keep[index] = 1;
      stack.push([start, index], [index, end]);
    }
  }
  return path.filter((_, i) => keep[i] === 1);
}

/** 가장 많이 나온 이동 수단 (정지·모름은 세지 않음) */
export function dominantMode(modes: (string | null | undefined)[]): string | null {
  const counts = new Map<string, number>();
  for (const m of modes) {
    if (!m || m === 'STATIONARY' || m === 'UNKNOWN') continue;
    counts.set(m, (counts.get(m) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [m, c] of counts) {
    if (c > bestCount) {
      best = m;
      bestCount = c;
    }
  }
  return best;
}
