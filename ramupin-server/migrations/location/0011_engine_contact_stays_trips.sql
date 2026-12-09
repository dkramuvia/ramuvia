-- 위치수집 설계서 v1.0 (12-09) 4·8단계
--
-- 1) 마지막 통신 시각 (설계서 11장)
--    새 위치 엔진은 머무는 동안 위치를 보내지 않고 30분마다 생존 신호만 보냅니다.
--    이상징후 '신호 두절' 을 마지막 위치 시각(last_measured_at)으로 재면 집에 가만히 있는 사람이 30분마다 두절로 잡힙니다.
--    그래서 위치든 생존 신호든 마지막으로 연락이 온 시각을 따로 둡니다.
--    engine_heartbeat_sec: 새 엔진이면 생존 신호 주기(초). 두절 첫 단계를 '갱신 지연'(주기 × 2) 아래로 울리지 않게 씁니다
ALTER TABLE location.user_status ADD COLUMN IF NOT EXISTS last_contact_at timestamptz;
UPDATE location.user_status SET last_contact_at = last_measured_at WHERE last_contact_at IS NULL;
ALTER TABLE location.user_status ALTER COLUMN last_contact_at SET NOT NULL;
ALTER TABLE location.user_status ADD COLUMN IF NOT EXISTS engine_heartbeat_sec integer;
CREATE INDEX IF NOT EXISTS user_status_last_contact_idx ON location.user_status (last_contact_at);

-- 2) 체류 (설계서 12.1 stays): 도착(ARRIVE) 때 만들고 출발(DEPART) 때 끝 시각을 적습니다
--    좌표는 다른 위치 칸처럼 칸마다 암호화합니다 (common/location-crypto.ts)
--    0001 에 만들어 둔 옛 stays(geog·arrived_at, 좌표 평문)는 쓰는 곳이 없어 비어 있습니다.
--    비어 있으면 지우고, 혹시 행이 있으면 stays_v0 으로 이름만 바꿔 남깁니다
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'location' AND table_name = 'stays' AND column_name = 'arrived_at') THEN
    IF EXISTS (SELECT 1 FROM location.stays LIMIT 1) THEN
      ALTER TABLE location.stays RENAME TO stays_v0;
      ALTER INDEX IF EXISTS location.stays_user_time_idx RENAME TO stays_v0_user_time_idx;
    ELSE
      DROP TABLE location.stays;
    END IF;
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS location.stays (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL,
  latitude_enc   bytea NOT NULL,
  longitude_enc  bytea NOT NULL,
  radius_m       integer NOT NULL,
  started_at     timestamptz NOT NULL,
  ended_at       timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stays_user_started_idx ON location.stays (user_id, started_at DESC);
-- 사용자당 진행 중인 체류는 하나
CREATE UNIQUE INDEX IF NOT EXISTS stays_user_open_idx ON location.stays (user_id) WHERE ended_at IS NULL;

-- 3) 이동 구간 (설계서 12.1 trips): 출발 때 만들고 이동 점을 쌓다가, 도착 때 경로를 단순화(Douglas-Peucker)해 닫습니다
--    path_enc: { p: [[위도, 경도, 측정 시각(ms)], ...], m: { 이동 수단: 점 개수 } } 를 통째로 암호화
CREATE TABLE IF NOT EXISTS location.trips (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL,
  started_at     timestamptz NOT NULL,
  ended_at       timestamptz,
  path_enc       bytea NOT NULL,
  point_count    integer NOT NULL DEFAULT 0,
  raw_count      integer NOT NULL DEFAULT 0,
  distance_m     integer NOT NULL DEFAULT 0,
  -- 가장 많이 나온 이동 수단 (WALKING / CYCLING / VEHICLE ...)
  mode           text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trips_user_started_idx ON location.trips (user_id, started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS trips_user_open_idx ON location.trips (user_id) WHERE ended_at IS NULL;
