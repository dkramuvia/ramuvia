-- 원본 좌표 보관 기간 (위치수집 설계서 12.4, 20장 Q6 — 12-10 대표 결정 7일).
-- 등급 정책에 rawLocationRetentionDays 를 넣으면 보관 배치가 매일 그보다 오래된 원본 좌표를 지웁니다.
-- 지우기 전에 동선 기간(locationRetentionDays) 안의 원본은 머문 곳·이동 구간으로 요약합니다 (retention.service.ts).
-- 이미 값이 있으면(관리자가 바꾼 값) 그대로 둡니다. 관리자 화면 '등급 정책' 에서 바꿉니다
UPDATE config.plan_policies
SET policy = policy || jsonb_build_object('rawLocationRetentionDays', 7)
WHERE NOT (policy ? 'rawLocationRetentionDays');
