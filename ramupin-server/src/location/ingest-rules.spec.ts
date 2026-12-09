import { describe, expect, it } from 'vitest';

import { ENGINE_DEFAULTS, engineParams, staleThresholdSec } from './engine-params.js';
import { correctFuture, dropSpeedOutliers, FUTURE_SLACK_MS, MAX_AGE_MS, newSeqOnly } from './ingest-rules.js';

const NOW = Date.parse('2026-12-09T03:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

describe('설계서 12.2 규칙 1 — seq 중복', () => {
  it('이미 받은 seq 는 빠지고 seq 없는 점(옛 앱)은 남는다', () => {
    const seen = new Set([1, 2]);
    const out = newSeqOnly([{ seq: 1 }, { seq: 3 }, { seq: null }, {}], (n) => seen.has(n));
    expect(out).toEqual([{ seq: 3 }, { seq: null }, {}]);
  });

  it('같은 요청 안의 같은 seq 는 하나만', () => {
    expect(newSeqOnly([{ seq: 5, a: 1 }, { seq: 5, a: 2 }], () => false)).toEqual([{ seq: 5, a: 1 }]);
  });
});

describe('설계서 12.2 규칙 2 — 미래 시각 보정', () => {
  it('5분 넘게 미래면 받은 시각으로 고친다', () => {
    const r = correctFuture([{ measuredAt: at(FUTURE_SLACK_MS + 60_000) }], NOW);
    expect(r.corrected).toBe(1);
    expect(r.points[0].measuredAt).toBe(at(0));
  });

  it('5분 안의 미래는 그대로', () => {
    const r = correctFuture([{ measuredAt: at(60_000) }], NOW);
    expect(r).toEqual({ points: [{ measuredAt: at(60_000) }], corrected: 0, tooOld: 0 });
  });

  it('7일 넘은 점은 버린다', () => {
    const r = correctFuture([{ measuredAt: at(-MAX_AGE_MS - 1000) }, { measuredAt: at(-1000) }], NOW);
    expect(r.tooOld).toBe(1);
    expect(r.points).toHaveLength(1);
  });
});

describe('설계서 12.2 규칙 4 — 튀는 값', () => {
  const p = (lat: number, lng: number, offsetSec: number) => ({ latitude: lat, longitude: lng, measuredAt: at(offsetSec * 1000) });

  it('직전 좌표에서 300km/h 넘게 간 점은 빠진다', () => {
    // 위도 0.1도 ≈ 11km 를 10초에 = 약 4000km/h
    const prev = p(37.5, 127.0, 0);
    const out = dropSpeedOutliers(prev, [p(37.6, 127.0, 10), p(37.5001, 127.0, 20)], 300);
    expect(out).toEqual([p(37.5001, 127.0, 20)]);
  });

  it('보통 속도는 그대로 (차량 100km/h)', () => {
    // 위도 0.0025도 ≈ 278m 를 10초에 = 약 100km/h
    const out = dropSpeedOutliers(p(37.5, 127.0, 0), [p(37.5025, 127.0, 10)], 300);
    expect(out).toHaveLength(1);
  });

  it('튄 점 다음 점은 튄 점이 아니라 그 전 점과 비교한다', () => {
    const out = dropSpeedOutliers(p(37.5, 127.0, 0), [p(38.5, 127.0, 5), p(37.5003, 127.0, 30)], 300);
    expect(out).toEqual([p(37.5003, 127.0, 30)]);
  });

  it('직전 좌표가 없으면 다 받는다', () => {
    expect(dropSpeedOutliers(null, [p(37.5, 127, 0)], 300)).toHaveLength(1);
  });

  it('시각이 같은데 1km 넘게 떨어지면 튄 값', () => {
    expect(dropSpeedOutliers(p(37.5, 127, 0), [p(37.52, 127, 0)], 300)).toHaveLength(0);
  });
});

describe('설계서 7장 — 원격 설정', () => {
  it('값이 없으면 초깃값', () => {
    expect(engineParams({})).toEqual(ENGINE_DEFAULTS);
  });

  it('정책 engine 묶음 값을 쓰고, 숫자가 아니면 초깃값', () => {
    const p = engineParams({ engine: { batchIntervalSec: 60, headingChangeDeg: 'x' } });
    expect(p.batchIntervalSec).toBe(60);
    expect(p.headingChangeDeg).toBe(30);
  });

  it('갱신 지연 = 생존 주기 × 2', () => {
    expect(staleThresholdSec(engineParams({}))).toBe(3600);
  });
});
