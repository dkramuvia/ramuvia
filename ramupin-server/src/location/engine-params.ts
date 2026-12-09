import type { Policy } from '../config/policy.js';

/**
 * 위치 엔진 파라미터 (위치수집 최적화 설계서 v1.0 7장, 2026-12-09).
 *
 * 모두 등급 정책의 `engine` 묶음에 들어 있어 관리자 화면에서 바꿀 수 있습니다 (앱 업데이트 없이 조정).
 * 앱은 정책 API(GET /me/policy)로 받고, 서버도 수신 규칙(튀는 값 등)에 같은 값을 씁니다.
 * 값이 없으면 아래 기본값 (설계서 초깃값). 관리자 화면 항목: admin/policy-fields.ts 의 '위치 엔진'
 *
 * 설계서와 다른 점: STOP_SPEED 0.5m/s 는 관리자 화면이 정수만 받아 2km/h(약 0.56m/s)로 둡니다.
 * STALE_THRESHOLD 는 따로 두지 않고 생존 신호 주기 × 2 로 계산합니다 (설계서 그대로).
 */
export const ENGINE_DEFAULTS = {
  stationaryGeofenceRadiusM: 150,
  heartbeatIntervalSec: 1800,
  motionCheckTimeoutSec: 30,
  departMinDistanceM: 40,
  sendDistanceWalkM: 40,
  sendDistanceBikeM: 100,
  sendDistanceVehicleLowM: 150,
  sendDistanceVehicleHighM: 400,
  headingChangeDeg: 30,
  maxNoUpdateMovingSec: 120,
  batchIntervalSec: 90,
  stopSpeedKmh: 2,
  stopSpeedDurationSec: 30,
  stopConfirmWalkSec: 90,
  stopConfirmVehicleSec: 180,
  stopRadiusM: 50,
  liveIntervalSec: 5,
  liveMaxDurationSec: 300,
  liveKeepaliveSec: 60,
  accuracyRejectM: 100,
  speedOutlierKmh: 300,
  noContactSec: 7200,
} as const;

export type EngineParams = { -readonly [K in keyof typeof ENGINE_DEFAULTS]: number };

/** 정책의 engine 묶음에서 값을 읽습니다. 없거나 숫자가 아니면 기본값 */
export function engineParams(policy: Policy): EngineParams {
  const raw = policy.engine;
  const source = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out = { ...ENGINE_DEFAULTS } as EngineParams;
  for (const key of Object.keys(ENGINE_DEFAULTS) as (keyof EngineParams)[]) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return out;
}

/** '갱신 지연' 기준 (설계서 7장 STALE_THRESHOLD = 생존 주기 × 2) */
export const staleThresholdSec = (p: EngineParams) => p.heartbeatIntervalSec * 2;
