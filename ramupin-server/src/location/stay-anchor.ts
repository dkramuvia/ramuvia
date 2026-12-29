import { ANOMALY_RULES, distanceM } from '../anomaly/anomaly.rules.js';

/** 중간 점은 오차가 이보다 크면 '자리를 벗어남' 판정에 쓰지 않습니다 (실내 튐으로 머문 시간이 끊기지 않게) */
const MAX_ACCURACY_M = 100;

export interface StayPoint {
  latitude: number;
  longitude: number;
  measuredAt: string;
  accuracy?: number | null;
}

export interface StayAnchor {
  latitude: number;
  longitude: number;
}

/**
 * 한 번에 받은 점들을 시간 순으로 훑어 머문 자리(기준점)와 그 시작 시각을 정합니다.
 *
 * 12-07 대표: 친구가 이동했는데도 '같은 자리에서 25시간 31분'.
 * 예전에는 묶음의 **마지막 점만** 봤습니다. 폰이 절전 중이면 위치를 모아 두었다가 나중에 한꺼번에 보내는데,
 * 나갔다가 돌아온 뒤 보낸 묶음은 마지막 점이 다시 기준점 근처라 '나간 적 없음' 이 되어 머문 시간이 이어졌습니다.
 * 이제 중간 점 중 하나라도 반경 밖이면 그때 자리를 옮기고, 돌아온 자리에서 다시 잽니다.
 *
 * @param points 시간 순으로 정렬된, 이미 저장된 상태보다 새 점들. 마지막 점은 예전처럼 오차와 상관없이 봅니다
 */
export function walkStayAnchor(
  anchor: StayAnchor | null,
  fixedSince: Date | null,
  points: StayPoint[],
): { anchor: StayAnchor; fixedSince: Date } | null {
  let cur = anchor;
  let since = fixedSince;
  points.forEach((p, i) => {
    const last = i === points.length - 1;
    if (!last && p.accuracy != null && p.accuracy > MAX_ACCURACY_M) return;
    // 12-15 대표 피그마 (13191:6183) '위치 고정 48시간이 지나도 알림이 안 옴': 사무실에 둔 폰이 실내에서 오차 큰 점
    // (예: 50m 밖, 오차 150m) 하나만 와도 '자리를 옮김' 으로 보고 머문 시간을 0 부터 다시 셌습니다.
    // 이제 점의 오차 범위보다도 멀어야 옮긴 것으로 봅니다. 진짜 이동(수백 m 이상)은 오차가 커도 그대로 잡힙니다
    const leaveM = Math.max(ANOMALY_RULES.fixedRadiusM, p.accuracy ?? 0);
    const movedAway = !cur || !since || distanceM(cur.latitude, cur.longitude, p.latitude, p.longitude) > leaveM;
    if (movedAway) {
      cur = { latitude: p.latitude, longitude: p.longitude };
      since = new Date(p.measuredAt);
    }
  });
  return cur && since ? { anchor: cur, fixedSince: since } : null;
}
