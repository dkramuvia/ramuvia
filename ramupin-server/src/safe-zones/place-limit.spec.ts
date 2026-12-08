import { describe, expect, it } from 'vitest';

import { placeLimitReached } from './safe-zone.service.js';

/**
 * 장소 한도 판정 (12-07 대표: 한도 초과 안내가 떠도 저장을 여러 번 누르면 등록됨).
 * 동시에 온 요청은 safe-zone.service.ts create() 가 users 행을 잠가 줄을 세우고,
 * 각 요청은 앞 요청이 넣은 장소까지 센 수로 이 판정을 받습니다.
 */
describe('장소 한도', () => {
  it('한도보다 적으면 하나 더 만들 수 있다', () => {
    expect(placeLimitReached(2, 3)).toBe(false);
  });

  it('한도와 같으면 더 만들 수 없다', () => {
    expect(placeLimitReached(3, 3)).toBe(true);
  });

  it('이미 넘겨 있으면(예전 동시 저장으로 넘은 데이터) 더 만들 수 없다', () => {
    expect(placeLimitReached(5, 3)).toBe(true);
  });

  it('한도 0 이면 하나도 만들 수 없다', () => {
    expect(placeLimitReached(0, 0)).toBe(true);
  });

  it('줄을 선 요청들은 차례로 늘어난 수로 판정받아 한도만큼만 들어간다', () => {
    const limit = 3;
    let count = 1;
    const results = Array.from({ length: 5 }, () => {
      if (placeLimitReached(count, limit)) return 'rejected';
      count += 1;
      return 'created';
    });
    expect(results).toEqual(['created', 'created', 'rejected', 'rejected', 'rejected']);
    expect(count).toBe(limit);
  });
});
