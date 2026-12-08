import { describe, expect, it } from 'vitest';

import { walkStayAnchor } from './stay-anchor.js';

/** 머문 자리 판정 (지도 마커 '같은 자리에서 N분') */
const home = { latitude: 37.15, longitude: 127.07 };
const away = { latitude: 37.16, longitude: 127.07 }; // 약 1.1km 북쪽
const since = new Date('2026-12-05T00:00:00Z');
const at = (iso: string, p: { latitude: number; longitude: number }, accuracy?: number) => ({ ...p, measuredAt: iso, accuracy });

describe('walkStayAnchor', () => {
  it('처음 받은 점이면 그 점에서 시작합니다', () => {
    const r = walkStayAnchor(null, null, [at('2026-12-06T10:00:00Z', home)]);
    expect(r?.fixedSince.toISOString()).toBe('2026-12-06T10:00:00.000Z');
  });

  it('반경 안에 있으면 머문 시각을 그대로 둡니다', () => {
    const r = walkStayAnchor(home, since, [at('2026-12-06T10:00:00Z', home)]);
    expect(r?.fixedSince).toEqual(since);
  });

  it('나갔다 돌아온 묶음이면 돌아온 시각부터 다시 잽니다 (12-07 대표)', () => {
    const r = walkStayAnchor(home, since, [
      at('2026-12-06T10:00:00Z', home),
      at('2026-12-06T11:00:00Z', away),
      at('2026-12-06T13:00:00Z', home),
      at('2026-12-06T14:00:00Z', home),
    ]);
    expect(r?.fixedSince.toISOString()).toBe('2026-12-06T13:00:00.000Z');
    expect(r?.anchor).toEqual(home);
  });

  it('오차가 큰 중간 점 하나로는 끊지 않습니다', () => {
    const r = walkStayAnchor(home, since, [at('2026-12-06T11:00:00Z', away, 900), at('2026-12-06T12:00:00Z', home)]);
    expect(r?.fixedSince).toEqual(since);
  });
});
