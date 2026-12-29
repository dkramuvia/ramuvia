import { describe, expect, it } from 'vitest';

import { SCHEDULED_LIMIT_POLICY_KEY, scheduledLimitReached } from './scheduled-message.service.js';

/** 12-15 대표 피그마 (13191:6177): 일반 등급 예약 메시지는 두 명이 아니라 두 개 */
describe('scheduledLimitReached (예약 메시지 개수 한도)', () => {
  it('한도 2 에서 1개가 있으면 하나 더 걸 수 있음', () => {
    expect(scheduledLimitReached(1, 2)).toBe(false);
  });

  it('한도 2 에서 2개가 있으면 (받는 사람이 같아도) 더 못 검', () => {
    expect(scheduledLimitReached(2, 2)).toBe(true);
  });

  it('한도 0 이면 하나도 못 검', () => {
    expect(scheduledLimitReached(0, 0)).toBe(true);
  });

  it('관리자 화면의 기존 정책 키를 그대로 씀 (DB 값 이전 없이)', () => {
    expect(SCHEDULED_LIMIT_POLICY_KEY).toBe('scheduledMessageRecipientLimit');
  });
});
