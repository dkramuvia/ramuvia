import { describe, expect, it } from 'vitest';

import { distanceM, FRESH_MINUTES, isFreshForNearby, NEARBY_RADIUS_M } from './nearby.service.js';

/**
 * 근처 판정의 거리 계산.
 *
 * 경도 1도의 길이는 위도에 따라 줄어듭니다 (적도 111km, 서울 약 88km).
 * `cos(위도)` 를 빠뜨리면 동서 방향이 서울에서 1.25배로 나와, 1km 로 잡아도 800m 만 걸립니다.
 */

const 서울 = { lat: 37.4763, lng: 126.8879 };

/** 위도 1도 = 약 111,320m */
const 북쪽으로 = (m: number) => ({ lat: 서울.lat + m / 111_320, lng: 서울.lng });
/** 경도는 cos(위도) 만큼 짧습니다 */
const 동쪽으로 = (m: number) => ({ lat: 서울.lat, lng: 서울.lng + m / (111_320 * Math.cos((서울.lat * Math.PI) / 180)) });

describe('distanceM', () => {
  it('같은 자리는 0', () => {
    expect(distanceM(서울.lat, 서울.lng, 서울.lat, 서울.lng)).toBe(0);
  });

  it('북쪽 500m', () => {
    const p = 북쪽으로(500);
    expect(distanceM(서울.lat, 서울.lng, p.lat, p.lng)).toBeCloseTo(500, 0);
  });

  it('동쪽 500m — 경도 보정이 들어가야 맞습니다', () => {
    const p = 동쪽으로(500);
    expect(distanceM(서울.lat, 서울.lng, p.lat, p.lng)).toBeCloseTo(500, 0);
  });

  it('1km 경계', () => {
    const 안 = 동쪽으로(NEARBY_RADIUS_M - 50);
    const 밖 = 동쪽으로(NEARBY_RADIUS_M + 50);
    expect(distanceM(서울.lat, 서울.lng, 안.lat, 안.lng)).toBeLessThan(NEARBY_RADIUS_M);
    expect(distanceM(서울.lat, 서울.lng, 밖.lat, 밖.lng)).toBeGreaterThan(NEARBY_RADIUS_M);
  });

  it('방향이 반대여도 같은 거리', () => {
    const 북 = 북쪽으로(300);
    const 남 = 북쪽으로(-300);
    expect(distanceM(서울.lat, 서울.lng, 북.lat, 북.lng)).toBeCloseTo(distanceM(서울.lat, 서울.lng, 남.lat, 남.lng), 1);
  });
});

/**
 * 12-15 대표 피그마: 친구를 삭제하고 근처 찾기를 했는데 안 나옴.
 * 새 위치 엔진은 머무는 동안 좌표를 보내지 않고 생존 신호만 보내, 같은 자리에 30분 넘게 있으면 빠졌습니다
 */
describe('isFreshForNearby', () => {
  const now = new Date('2026-12-15T10:00:00.000Z');
  const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();

  it('좌표가 최근이면 근처로 씁니다', () => {
    expect(isFreshForNearby({ measuredAt: minutesAgo(5) }, undefined, now)).toBe(true);
  });

  it('좌표도 연락도 오래됐으면 빠집니다', () => {
    expect(isFreshForNearby({ measuredAt: minutesAgo(FRESH_MINUTES + 30) }, { at: minutesAgo(FRESH_MINUTES + 5) }, now)).toBe(false);
  });

  it('좌표는 오래됐어도 머무는 중 생존 신호가 최근이면 아직 그 자리입니다', () => {
    expect(isFreshForNearby({ measuredAt: minutesAgo(120) }, { at: minutesAgo(3) }, now)).toBe(true);
  });

  it('연락 기록이 없으면 좌표 시각만 봅니다', () => {
    expect(isFreshForNearby({ measuredAt: minutesAgo(FRESH_MINUTES + 1) }, undefined, now)).toBe(false);
  });
});
