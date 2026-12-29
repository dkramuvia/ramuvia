/**
 * 이상징후 판정 규칙 (docs/anomaly-alerts.md).
 *
 * 여기 숫자는 전부 기본값입니다. WBS 2.1(수치 하드코딩 금지)에 따라
 * 관리자 화면에서 바꿀 수 있어야 하므로, 나중에 정책 테이블에서 읽도록 바꿉니다.
 * TODO(관리자 웹): ANOMALY_RULES 를 DB 정책값으로 교체
 */

/** 트랙 = 무엇을 보고 판단하는가 */
export type AnomalyTrack =
  /** A·B 배터리 */
  | 'battery'
  /** C·D 위치 고정 */
  | 'gps_fixed'
  /** E·F 위치 고정 + 배터리 0% (최우선) */
  | 'fixed_battery_zero'
  /** G·H 위치 고정 + 충전 중 */
  | 'fixed_charging'
  /** I·J 신호 두절 */
  | 'no_signal'
  /**
   * I·J 신호 두절인데, 끊기기 전에 한자리에 오래 있었음 (회사·집에 둔 폰이 밤새 잠듦).
   * 12-09 대표: 회사에 있는 친구가 '위치가 확인되지 않아요' 로 경보가 울렸습니다 → 같은 자리에 있다고 알립니다
   */
  | 'no_signal_still';

/** 알림을 어디로 보내는가 */
export type AnomalyTarget = 'friends' | 'monitoring';

export interface AnomalyStage {
  /** 기록에 남는 단계 이름 */
  stage: string;
  /** 이 시간(분)을 넘으면 이 단계 */
  afterMinutes: number;
}

export const ANOMALY_RULES = {
  /** 위치가 이 반경(m) 안에 있으면 "안 움직였다" (09-17 확정: 실내 GPS 오차 100m 를 고려) */
  fixedRadiusM: 50,
  /** 배터리가 이 값 이하면 "부족" 알림 (WBS 9.1) */
  lowBatteryPercent: 10,
  /**
   * 한 번 열린 "배터리 부족"은 이 값을 넘게 충전돼야 닫습니다.
   * 대표 리포트 55: 10% 를 경계로 9↔11% 를 오가면 열고 닫기를 반복해 배터리 경고가 계속 왔습니다
   */
  lowBatteryClearPercent: 20,
  /**
   * 신호가 끊겼을 때 마지막 배터리가 이 값 미만이면 배터리 트랙으로 봅니다 (09-17 확정).
   * 자연 방전으로 설명되므로 최우선 위험군(신호 두절)에서 뺍니다.
   */
  noSignalMinBatteryPercent: 20,
  /** 신호가 끊기기 전에 이 시간(분) 넘게 한자리에 있었으면 'no_signal_still' 로 봅니다 */
  noSignalStayedMinutes: 60,

  /** 배터리 0% 가 지속된 시간 */
  battery: [
    { stage: 'zero', afterMinutes: 0 },
    { stage: '3h', afterMinutes: 3 * 60 },
    { stage: '12h', afterMinutes: 12 * 60 },
    { stage: '24h', afterMinutes: 24 * 60 },
    { stage: '48h', afterMinutes: 48 * 60 },
  ] satisfies AnomalyStage[],

  /** 한 자리에 머문 시간 (야간 제외 없음 — 09-17 확정) */
  gpsFixed: [
    { stage: '12h', afterMinutes: 12 * 60 },
    { stage: '24h', afterMinutes: 24 * 60 },
    { stage: '48h', afterMinutes: 48 * 60 },
  ] satisfies AnomalyStage[],

  /**
   * 신호가 끊긴 시간. 12-04 이동수신 보고서 문제 2: 3~5시간 끊겨도 보호자가 몰랐습니다 → 1시간 단계를 더합니다
   */
  noSignal: [
    { stage: '30m', afterMinutes: 30 },
    { stage: '1h', afterMinutes: 60 },
    { stage: '3h', afterMinutes: 3 * 60 },
    { stage: '12h', afterMinutes: 12 * 60 },
    { stage: '24h', afterMinutes: 24 * 60 },
    { stage: '48h', afterMinutes: 48 * 60 },
  ] satisfies AnomalyStage[],
} as const;

/**
 * 사람마다 다른 경고 기준 (안전 & SOS > 긴급 연락 시간 수정, 피그마 v2.5 878).
 * 10-30·11-02 대표님 확정: 기본 48시간 · 10%, 입력란이 비어 있으면(null) 그 경고는 보내지 않습니다.
 */
export interface AlertPrefs {
  /** 위치 고정 단계. 비어 있으면 위치 고정 경고를 보내지 않습니다 */
  fixedStages: readonly AnomalyStage[];
  /** 이 값 이하면 배터리 부족. null 이면 보내지 않습니다 */
  lowBatteryPercent: number | null;
}

/** 사용자가 고를 수 있는 범위. 앱 입력란과 서버 검사가 같은 값을 씁니다 */
export const ALERT_PREF_LIMITS = {
  defaultFixedHours: 48,
  minFixedHours: 3,
  maxFixedHours: 168,
  defaultLowBatteryPercent: 10,
  minLowBatteryPercent: 5,
  maxLowBatteryPercent: 50,
} as const;

/** 1인 가구와 예전 판정용: 12·24·48시간 단계 + 10% */
export const DEFAULT_ALERT_PREFS: AlertPrefs = {
  fixedStages: ANOMALY_RULES.gpsFixed,
  lowBatteryPercent: ANOMALY_RULES.lowBatteryPercent,
};

/**
 * 이 사람에게 쓸 기준.
 * 1인 가구는 안심 모드에서 고른 시간(12·24·48) 단계에 기관 문자가 묶여 있어 예전 단계를 그대로 씁니다.
 */
export function alertPrefsFor(setting: { fixedHours: number | null; lowBatteryPercent: number | null } | undefined, singleHousehold: boolean): AlertPrefs {
  if (singleHousehold) return DEFAULT_ALERT_PREFS;
  const hours = setting ? setting.fixedHours : ALERT_PREF_LIMITS.defaultFixedHours;
  return {
    fixedStages: hours === null ? [] : [{ stage: `${hours}h`, afterMinutes: hours * 60 }],
    lowBatteryPercent: setting ? setting.lowBatteryPercent : ALERT_PREF_LIMITS.defaultLowBatteryPercent,
  };
}

/**
 * 열려 있는 "배터리 부족"을 그대로 둘지. 닫는 기준은 여는 기준보다 높습니다 (20%, 기준을 높였으면 +10%)
 */
export function keepLowBatteryOpen(battery: number | null, lowBatteryPercent: number | null = ANOMALY_RULES.lowBatteryPercent): boolean {
  if (lowBatteryPercent === null) return false;
  const clear = Math.max(ANOMALY_RULES.lowBatteryClearPercent, lowBatteryPercent + 10);
  return battery != null && battery <= clear;
}

/** 지난 시간으로 지금 몇 단계인지. 아직 첫 단계도 안 되면 null */
export function stageFor(stages: readonly AnomalyStage[], elapsedMinutes: number): string | null {
  let current: string | null = null;
  for (const s of stages) {
    if (elapsedMinutes >= s.afterMinutes) current = s.stage;
  }
  return current;
}

/** 두 점 사이 거리(m). 짧은 거리라 단순 평면 근사로 충분합니다 */
export function distanceM(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const EARTH_R = 6_371_000;
  const toRad = Math.PI / 180;
  const dLat = (bLat - aLat) * toRad;
  const dLng = (bLng - aLng) * toRad * Math.cos(((aLat + bLat) / 2) * toRad);
  return Math.sqrt(dLat * dLat + dLng * dLng) * EARTH_R;
}

export interface StatusSnapshot {
  lastMeasuredAt: Date;
  /**
   * 위치든 생존 신호든 마지막 연락 (설계서 11장, 12-09). 새 위치 엔진은 머무는 동안 위치를 보내지 않고
   * 생존 신호만 보내므로, 신호 두절은 이것으로 잽니다. 없으면 lastMeasuredAt
   */
  lastContactAt?: Date;
  /** 새 위치 엔진의 생존 신호 주기(초). 두절 첫 단계를 '갱신 지연'(주기 × 2)보다 이르게 울리지 않습니다 */
  engineHeartbeatSec?: number | null;
  /** 새 엔진이 '머무는 중'(체류 열림) 인 채로 끊겼는지. 그러면 오래 머문 것과 같이 '같은 자리' 로 알립니다 */
  engineStationary?: boolean;
  /**
   * 확인 푸시로 응답을 확인하는 사람인지 (새 엔진 + 푸시 받을 기기 있음, 12-15 대표 결정).
   * true 면 신호 두절은 마지막 통신이 아니라 **응답없음이 된 때부터** 셉니다
   */
  responseChecked?: boolean;
  /** 확인 푸시에 60초 안에 답이 없었던 때. 답했거나 아직 확인 전이면 없음 */
  noResponseSince?: Date | null;
  lastBattery: number | null;
  lastCharging: boolean | null;
  fixedSince: Date;
  batteryZeroSince: Date | null;
}

export interface Detection {
  track: AnomalyTrack;
  stage: string;
}

/**
 * 지금 이 사용자에게 열려 있어야 하는 이상징후를 모두 구합니다.
 *
 * 규칙:
 * - 신호가 끊겼으면(마지막 수신이 오래됨) 위치·배터리는 옛날 값이라 "고정"으로 세지 않습니다.
 * - 위치 고정과 배터리 0% 가 겹치면 조합 트랙으로만 봅니다 (단독 트랙 중복 제거).
 */
export function detect(status: StatusSnapshot, now: Date, prefs: AlertPrefs = DEFAULT_ALERT_PREFS): Detection[] {
  const minutes = (from: Date) => (now.getTime() - from.getTime()) / 60_000;
  const found: Detection[] = [];

  // 마지막 연락 (위치 점 또는 생존 신호). 옛 앱은 위치 점뿐입니다
  const lastSignal = status.lastContactAt && status.lastContactAt > status.lastMeasuredAt ? status.lastContactAt : status.lastMeasuredAt;
  const sinceLastPoint = minutes(lastSignal);
  const battery = status.lastBattery;

  // ── 신호 두절: 마지막 배터리가 20% 이상일 때만. 그보다 낮으면 그냥 방전으로 봅니다
  // 새 엔진은 생존 신호가 30분마다라, '갱신 지연'(주기 × 2) 전 단계는 울리지 않습니다 (설계서 7장 STALE_THRESHOLD)
  const staleMinutes = status.engineHeartbeatSec ? (status.engineHeartbeatSec * 2) / 60 : 0;
  // 12-15 대표 결정: 확인 푸시를 받을 수 있는 사람은 '응답없음' 이 된 때부터 단계를 셉니다.
  // 폰이 잠들어 있을 뿐이면 푸시에 답하므로 헛경보가 줄어듭니다. 응답없음 전에는 두절로 보지 않습니다
  const noSignalStage = status.responseChecked
    ? status.noResponseSince
      ? stageFor(ANOMALY_RULES.noSignal, minutes(status.noResponseSince))
      : null
    : stageFor(
        ANOMALY_RULES.noSignal.filter((s) => s.afterMinutes >= staleMinutes),
        sinceLastPoint,
      );
  if (noSignalStage !== null) {
    if (battery != null && battery >= ANOMALY_RULES.noSignalMinBatteryPercent) {
      // 끊기기 전 마지막 점까지 한자리에 있던 시간. 둘 다 끊긴 뒤로는 안 바뀌므로 단계가 올라가도 갈래가 그대로입니다
      const stayedMinutes = (lastSignal.getTime() - status.fixedSince.getTime()) / 60_000;
      // 엔진이 머무는 중으로 끊긴 폰도 같은 자리로 봅니다. 도착하고 1시간이 안 됐어도 폰이 잠든 것일 뿐입니다 (12-29 A38)
      const track = stayedMinutes >= ANOMALY_RULES.noSignalStayedMinutes || status.engineStationary ? 'no_signal_still' : 'no_signal';
      return [{ track, stage: noSignalStage }];
    }
    // 배터리가 낮은 채로 끊겼으면 배터리 트랙으로 넘깁니다.
    // 이때 위치는 옛날 값이라 "고정"을 세지 않습니다
    const batteryStage = stageFor(ANOMALY_RULES.battery, sinceLastPoint);
    return batteryStage ? [{ track: 'battery', stage: batteryStage }] : [];
  }

  // ── 여기부터는 신호가 살아 있는 상태
  const fixedMinutes = minutes(status.fixedSince);
  const fixedStage = stageFor(prefs.fixedStages, fixedMinutes);
  const zeroStage = status.batteryZeroSince ? stageFor(ANOMALY_RULES.battery, minutes(status.batteryZeroSince)) : null;

  if (fixedStage && zeroStage) {
    // E·F 최우선 위험군: 못 움직이는데 배터리까지 꺼짐
    found.push({ track: 'fixed_battery_zero', stage: fixedStage });
  } else if (fixedStage && status.lastCharging && battery === 100) {
    // G·H 충전기 꽂은 채 안 움직임
    found.push({ track: 'fixed_charging', stage: fixedStage });
  } else {
    if (fixedStage) found.push({ track: 'gps_fixed', stage: fixedStage });
    if (zeroStage) found.push({ track: 'battery', stage: zeroStage });
  }

  // 배터리 부족(기본 10%)은 단독 정보성 알림
  if (zeroStage === null && prefs.lowBatteryPercent !== null && battery != null && battery > 0 && battery <= prefs.lowBatteryPercent) {
    found.push({ track: 'battery', stage: 'low' });
  }

  return found;
}
