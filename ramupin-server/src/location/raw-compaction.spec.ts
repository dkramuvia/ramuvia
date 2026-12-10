import { describe, expect, it } from 'vitest';

import { compactRaw, type RawPoint } from './raw-compaction.js';

const HOME = { latitude: 37.4786, longitude: 126.8776 };
const WORK = { latitude: 37.4986, longitude: 126.8776 };
const t0 = Date.parse('2026-11-20T00:00:00Z');
const at = (min: number) => new Date(t0 + min * 60_000);
const pt = (p: { latitude: number; longitude: number }, min: number): RawPoint => ({ ...p, accuracy: 10, measuredAt: at(min) });

describe('원본 좌표 요약 (설계서 12.3, 20장 Q6)', () => {
  it('집에 머묾 → 이동 → 회사에 머묾 을 머문 곳 2개와 이동 1개로 나눈다', () => {
    const points: RawPoint[] = [];
    for (let m = 0; m <= 60; m += 5) points.push(pt(HOME, m));
    // 20분 동안 약 2.2km 북쪽으로
    for (let i = 1; i < 20; i++) points.push(pt({ latitude: HOME.latitude + (i / 20) * 0.02, longitude: HOME.longitude }, 60 + i));
    for (let m = 80; m <= 200; m += 5) points.push(pt(WORK, m));

    const { stays, trips } = compactRaw(points);
    expect(stays).toHaveLength(2);
    expect(stays[0].startedAt).toEqual(at(0));
    expect(stays[1].endedAt).toEqual(at(200));
    expect(trips).toHaveLength(1);
    expect(trips[0].distanceM).toBeGreaterThan(1500);
    expect(trips[0].rawCount).toBe(19);
    // 직선이라 단순화하면 양 끝만 남는다
    expect(trips[0].path.length).toBeLessThanOrEqual(3);
  });

  it('한자리에서 흔들린 점만 있으면 이동 구간을 만들지 않는다', () => {
    const points = [pt(HOME, 0), pt({ latitude: HOME.latitude + 0.0001, longitude: HOME.longitude }, 1), pt(HOME, 2)];
    expect(compactRaw(points).trips).toHaveLength(0);
  });

  it('빈 입력', () => {
    expect(compactRaw([])).toEqual({ stays: [], trips: [] });
  });
});
