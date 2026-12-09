-- 위치수집 최적화 설계서 v1.0 7장 파라미터 (12-09). 등급 정책의 engine 묶음에 초깃값을 넣습니다.
-- 이미 있는 값은 그대로 둡니다 (관리자가 바꾼 값 보존). 앱은 정책 API 로 받고, 관리자 화면 '위치 엔진' 에서 바꿉니다
UPDATE config.plan_policies
SET policy = jsonb_set(
      policy,
      '{engine}',
      jsonb_build_object(
        'stationaryGeofenceRadiusM', 150,
        'heartbeatIntervalSec', 1800,
        'motionCheckTimeoutSec', 30,
        'departMinDistanceM', 40,
        'sendDistanceWalkM', 40,
        'sendDistanceBikeM', 100,
        'sendDistanceVehicleLowM', 150,
        'sendDistanceVehicleHighM', 400,
        'headingChangeDeg', 30,
        'maxNoUpdateMovingSec', 120,
        'batchIntervalSec', 90,
        'stopSpeedKmh', 2,
        'stopSpeedDurationSec', 30,
        'stopConfirmWalkSec', 90,
        'stopConfirmVehicleSec', 180,
        'stopRadiusM', 50,
        'liveIntervalSec', 5,
        'liveMaxDurationSec', 300,
        'liveKeepaliveSec', 60,
        'accuracyRejectM', 100,
        'speedOutlierKmh', 300,
        'noContactSec', 7200
      ) || COALESCE(policy -> 'engine', '{}'::jsonb)
    ),
    updated_at = now();
