-- 히스토리 '받은 예약 메시지' (history.service.ts scheduledReceived): 받는 사람 기준으로 최근 것부터.
-- 그 조회는 늘 실패하지 않은 것만 보므로 부분 인덱스로 둡니다
CREATE INDEX IF NOT EXISTS scheduled_messages_target_idx ON member.scheduled_messages (target_id, updated_at DESC)
  WHERE failed_reason IS NULL;
