import { buildJourney } from '../journey/stay-detection.js';
import { pathDistanceM, simplifyPath } from './trip-path.js';

/**
 * 원본 좌표를 지우기 전에 머문 곳·이동 구간으로 요약합니다 (위치수집 설계서 12.3·12.4, 20장 Q6 — 12-10 대표 결정 원본 7일).
 *
 * 왜 필요한가: 머문 곳·이동 구간(stays/trips)은 새 위치 엔진(12-09)부터 쌓입니다. 그 전 기록과 옛 앱 사용자의 기록은
 * 원본 좌표뿐이라, 원본을 7일로 자르면 플래티넘(15일)·트리니티(30일)의 지난 동선이 사라집니다.
 * 그래서 지울 원본을 하루 동선과 같은 방법(buildJourney)으로 머문 곳과 그 사이 이동으로 나눠 저장한 뒤 지웁니다.
 */

export interface RawPoint {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  measuredAt: Date;
}

export interface CompactStay {
  latitude: number;
  longitude: number;
  startedAt: Date;
  endedAt: Date;
}

export interface CompactTrip {
  startedAt: Date;
  endedAt: Date;
  /** [위도, 경도, 측정 시각 ms] — 단순화한 경로 */
  path: [number, number, number][];
  rawCount: number;
  distanceM: number;
}

/** 머문 곳 사이 이동이 이보다 점이 적으면 구간으로 남기지 않습니다 */
const MIN_TRIP_POINTS = 2;

export function compactRaw(points: RawPoint[]): { stays: CompactStay[]; trips: CompactTrip[] } {
  const sorted = [...points].sort((a, b) => a.measuredAt.getTime() - b.measuredAt.getTime());
  if (sorted.length === 0) return { stays: [], trips: [] };
  const journey = buildJourney(sorted);
  const lastAt = sorted[sorted.length - 1].measuredAt;

  const stays: CompactStay[] = journey.stops.map((s) => ({
    latitude: s.latitude,
    longitude: s.longitude,
    startedAt: new Date(s.arrivedAt),
    // 마지막 머문 곳은 '아직 머무는 중' 으로 나오지만, 지울 원본의 끝까지로 닫습니다
    endedAt: s.leftAt ? new Date(s.leftAt) : lastAt,
  }));

  // 머문 곳 바깥 시간의 점들이 이동 구간입니다 (첫 머묾 전, 머묾 사이, 마지막 머묾 뒤)
  const gaps: [number, number][] = [];
  let cursor = -Infinity;
  for (const s of stays) {
    gaps.push([cursor, s.startedAt.getTime()]);
    cursor = s.endedAt.getTime();
  }
  gaps.push([cursor, Infinity]);

  const trips: CompactTrip[] = [];
  for (const [from, to] of gaps) {
    const seg = sorted.filter((p) => {
      const t = p.measuredAt.getTime();
      return t > from && t < to;
    });
    if (seg.length < MIN_TRIP_POINTS) continue;
    const raw: [number, number, number][] = seg.map((p) => [p.latitude, p.longitude, p.measuredAt.getTime()]);
    const distanceM = Math.round(pathDistanceM(raw));
    // 제자리에서 흔들린 점들(30m 미만)은 이동으로 치지 않습니다
    if (distanceM < 30) continue;
    const path = simplifyPath(raw);
    trips.push({ startedAt: seg[0].measuredAt, endedAt: seg[seg.length - 1].measuredAt, path, rawCount: seg.length, distanceM });
  }
  return { stays, trips };
}
