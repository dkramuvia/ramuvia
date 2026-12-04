import { describe, expect, it } from 'vitest';

import { assertNotPast, nextOccurrence } from './scheduled-message.service.js';

describe('nextOccurrence (매일 반복 예약)', () => {
  const now = Date.parse('2026-10-29T01:00:00Z');

  it('한 번만이면 지난 시각도 그대로', () => {
    const at = new Date('2026-10-28T23:00:00Z');
    expect(nextOccurrence(at, 'none', now)).toEqual(at);
  });

  it('매일인데 아직 안 온 시각이면 그대로', () => {
    const at = new Date('2026-10-29T02:00:00Z');
    expect(nextOccurrence(at, 'daily', now)).toEqual(at);
  });

  it('매일인데 지난 시각이면 다음 날 같은 시각', () => {
    expect(nextOccurrence(new Date('2026-10-28T23:00:00Z'), 'daily', now).toISOString()).toBe('2026-10-29T23:00:00.000Z');
  });

  it('며칠 밀렸으면 지난 날들은 건너뜀', () => {
    expect(nextOccurrence(new Date('2026-10-25T23:00:00Z'), 'daily', now).toISOString()).toBe('2026-10-29T23:00:00.000Z');
  });
});

describe('assertNotPast (지난 시각 예약 막기, 12-04 E-05)', () => {
  const now = Date.parse('2026-10-29T01:00:00Z');

  it('앞으로의 시각은 통과', () => {
    expect(() => assertNotPast(new Date('2026-10-29T02:00:00Z'), now)).not.toThrow();
  });

  it('1분 안쪽으로 지난 것은 봐줌', () => {
    expect(() => assertNotPast(new Date(now - 30_000), now)).not.toThrow();
  });

  it('지난 시각은 SCHEDULED_AT_PAST', () => {
    expect(() => assertNotPast(new Date('2026-10-28T23:00:00Z'), now)).toThrow();
  });
});
