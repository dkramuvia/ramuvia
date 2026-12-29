import { isLocationOutdated, outdatedLabel } from '@/features/friends/staleLocation';
import i18n from '@/i18n';
import { formatSpeed, usePreferencesStore } from '@/stores/preferencesStore';
import { formatRelativeTime } from '@/utils/time';
import type { Friend } from '@/types/models';

/**
 * 지도 마커에 띄울 상태 한 줄 (피그마 지도 메인, 2026-09-28판).
 *
 * 디자인에 나오는 문구는 세 가지입니다.
 *   `같은 자리에서 1시간 40분` · `걸어서 이동중` · `18km로 이동중`
 *
 * **속도만 보면 안 됩니다.** 실내에서는 가만히 있어도 위치 오차 때문에 속도가 튀어
 * (09-15 실측: 책상에 둔 폰이 시속 40km) "이동중" 이 뜹니다. 그래서
 * 활동 인식을 먼저 보고, 없을 때만 속도로 판단합니다 — 수집 쪽과 같은 기준입니다.
 */

/** 이 속도(km/h) 아래면 멈춘 것으로 봅니다 (adaptive.ts 의 MOVING_SPEED_KMH 와 같은 값) */
const MOVING_SPEED_KMH = 3;

/** 배지에 붙는 그림 종류 (피그마: 의자 · 신발 · 자전거 · 자동차 · 기차 · 비행기) */
/** hidden: 내가 숨기기 모드일 때 내 배지에만 (유령, 대표 리포트 2차 112) */
export type MovementKind = 'staying' | 'walking' | 'bicycle' | 'car' | 'train' | 'airplane' | 'hidden';

/**
 * 속도 구간 (km/h 이상).
 *
 * **임시 값입니다.** 피그마에는 예시 속도(18 · 60 · 170 · 700)만 적혀 있고 경계는
 * 정해진 것이 없습니다. 디자이너·대표님 확인이 나오면 **이 표만** 고치면 됩니다.
 * 위에서부터 큰 값 순으로 봅니다.
 */
const SPEED_STEPS: { atLeast: number; kind: MovementKind }[] = [
  { atLeast: 300, kind: 'airplane' },
  { atLeast: 110, kind: 'train' },
  { atLeast: 25, kind: 'car' },
  { atLeast: 7, kind: 'bicycle' },
  { atLeast: MOVING_SPEED_KMH, kind: 'walking' },
];

function kindForSpeed(speedKmh: number | null): MovementKind {
  if (speedKmh == null) return 'walking';
  return SPEED_STEPS.find((step) => speedKmh >= step.atLeast)?.kind ?? 'staying';
}

export interface StatusInput {
  /** 안드로이드 활동 인식 결과 ('walking' | 'vehicle' | 'still' ...). 없으면 속도로 판단 */
  activity?: string | null;
  speedKmh?: number | null;
  /** 언제부터 한자리에 있는지 (ISO). 서버가 주는 값 */
  stayedSince?: string | null;
  /**
   * 수집이 판단한 이동 여부 (내 것은 기기, 친구 것은 서버가 마지막 점에서). 있으면 이것을 먼저 믿습니다.
   * 11-27: 달리는 차에서 활동 인식이 '정지'·속도 없음이라 캐릭터는 움직이는데 '머무는 중' 으로 나왔습니다
   */
  moving?: boolean | null;
  /** 친구의 마지막 위치 시각 (ISO). 오래됐으면 이동 상태 대신 '위치 오래됨' 배지 */
  updatedAt?: string | null;
  /**
   * 위치수집 설계서 v1.0 11장 (12-09). 서버가 마지막 연락(위치 또는 생존 신호)으로 정한 상태.
   * 있으면 위치 시각 대신 이것으로 '오래됨' 을 판단합니다 — 새 엔진은 머무는 동안 위치를 보내지 않습니다
   */
  contactState?: Friend['contactState'];
  lastContactAt?: string | null;
  /** 새 엔진의 이동 수단 (WALKING · RUNNING · CYCLING · VEHICLE) */
  motionState?: string | null;
  /** 연락 확인 필요일 때 '배터리 N%였음' (설계서 11장 원인 추정) */
  battery?: number | null;
  /** 실시간(LIVE) 중 → '실시간 · ' (설계서 13장) */
  live?: boolean;
  /** 지켜보는데 LIVE 가 10초 안에 응답하지 않음 → '최근 위치 · ' (설계서 13장) */
  recentOnly?: boolean;
}

export interface MovementStatus {
  /** 배지에 쓸 한 줄 */
  text: string;
  /** 배지에 붙는 그림 */
  kind: MovementKind;
  /** 친구의 마지막 위치가 오래됨. 배지를 경고색으로 (12-04 이동수신 보고서 문제 6) */
  outdated?: boolean;
}

export function statusText(input: StatusInput): MovementStatus | null {
  const base = movementText(input);
  if (!base || base.outdated) return base;
  // 실시간·최근 위치 표시 (설계서 13장)
  if (input.live) return { ...base, text: i18n.t('map.statusAgo', { text: i18n.t('map.statusLive'), ago: base.text }) };
  if (input.recentOnly) return { ...base, text: i18n.t('map.statusAgo', { text: i18n.t('map.statusRecent'), ago: base.text }) };
  return base;
}

function movementText(input: StatusInput): MovementStatus | null {
  const { contactState, lastContactAt, battery, updatedAt } = input;
  // 설계서 11장: 새 데이터가 없다는 이유로 '정지' 로 바꾸지 않고, 연락 상태로 알립니다
  // 공유를 꺼도 마지막 위치는 보이므로(20장 Q3, 12-10 대표) 그 위치가 언제 것인지 붙입니다
  if (contactState === 'sharing_off') {
    const text = updatedAt
      ? i18n.t('map.statusAgo', { text: i18n.t('map.statusSharingOff'), ago: formatRelativeTime(updatedAt) })
      : i18n.t('map.statusSharingOff');
    return { text, kind: 'staying', outdated: true };
  }
  if (contactState === 'no_contact') {
    const text = battery != null ? i18n.t('map.statusNoContactBattery', { battery }) : i18n.t('map.statusNoContact');
    return { text, kind: 'staying', outdated: true };
  }
  // 푸시로 깨웠는데 60초 안에 답이 없음 (12-15 대표 결정). 마지막으로 연락된 때를 붙입니다
  if (contactState === 'no_response') {
    const text = lastContactAt ? i18n.t('map.statusNoResponseAgo', { ago: formatRelativeTime(lastContactAt) }) : i18n.t('map.statusNoResponse');
    // 이동 중이던 친구에게 소파 그림을 붙이지 않습니다 (12-19: 달리는 친구가 '머무는 중' 그림)
    return { text, kind: lastMovementKind(input), outdated: true };
  }
  if (contactState === 'stale' && lastContactAt) return { text: i18n.t('map.statusStale', { ago: formatRelativeTime(lastContactAt) }), kind: 'staying', outdated: true };
  if (contactState === 'low_battery') return { text: i18n.t('map.statusLowBattery'), kind: 'staying', outdated: true };
  const old = oldMovingPosition(input);
  if (old) return old;
  const moving = engineMovement(input);
  if (moving) return moving;
  return legacyText(input);
}

/**
 * 이동 중이라던 마지막 위치가 이만큼 지났으면 지금도 그 속도로 달린다고 쓰지 않습니다.
 * 보는 친구가 없으면 이동 좌표는 묶음 주기(지금 15분)마다 한꺼번에 옵니다
 */
const MOVING_TRUST_MS = 15 * 60_000;

/**
 * 이동 중이던 마지막 위치가 오래됨 → '마지막 위치 N분 전' (위치 나이).
 *
 * 12-11 에는 이 경우를 '같은 자리에서 N' 으로 보여 줬는데, 12-19 주행 시험에서 시속 96km 로 달리는 친구가
 * '같은 자리에서 16분' 으로 나왔습니다 (묶음 전송 사이). 새 위치가 없다는 것만으로는 멈췄는지 알 수 없으므로
 * 체류로 바꾸지 않고, 마지막 위치가 언제 것인지만 알립니다 (통합설계안 검토 5장: 체류·위치 나이·연락 나이 분리)
 */
function oldMovingPosition(input: StatusInput): MovementStatus | null {
  const { moving, updatedAt } = input;
  if (moving !== true || !updatedAt) return null;
  const at = new Date(updatedAt).getTime();
  if (Number.isNaN(at) || Date.now() - at < MOVING_TRUST_MS) return null;
  return { text: i18n.t('map.statusLastPosition', { ago: formatRelativeTime(updatedAt) }), kind: lastMovementKind(input) };
}

/** 마지막으로 알던 이동 수단 그림 (속도 숫자는 쓰지 않음) */
function lastMovementKind({ moving, motionState, speedKmh, activity }: StatusInput): MovementKind {
  if (moving !== true) return 'staying';
  if (motionState === 'WALKING' || motionState === 'RUNNING' || activity === 'walking' || activity === 'on_foot') return 'walking';
  if (motionState === 'CYCLING') return 'bicycle';
  const kind = kindForSpeed(speedKmh ?? null);
  return kind === 'staying' || kind === 'walking' || kind === 'bicycle' ? 'car' : kind;
}

/** 새 엔진이 알려 준 이동 수단 (이동 중일 때만). 오래된 위치면 '· 3분 전' 을 붙입니다 */
function engineMovement({ motionState, moving, speedKmh, updatedAt }: StatusInput): MovementStatus | null {
  if (!motionState || moving !== true) return null;
  // 이동 중인데 속도가 걷는 속도보다 낮으면 모르는 것으로 봅니다. 지하철 지하 구간은 GPS 가 없어
  // 역 와이파이·기지국 위치만 오고 그 속도는 0 이라, 달리는 중에 '0km/h로 이동중' 이 떴습니다 (12-24 대표 4호선)
  const speed = speedKmh != null && speedKmh >= MOVING_SPEED_KMH ? speedKmh : null;
  let status: MovementStatus | null = null;
  if (motionState === 'WALKING') status = { text: i18n.t('map.statusWalking'), kind: 'walking' };
  else if (motionState === 'RUNNING') status = { text: i18n.t('map.statusRunning'), kind: 'walking' };
  else if (motionState === 'CYCLING') status = { text: i18n.t('map.statusCycling'), kind: 'bicycle' };
  else if (motionState === 'VEHICLE') {
    const kind = kindForSpeed(speed);
    status = {
      text: speed != null ? i18n.t('map.statusMoving', { speed: formatSpeed(speed, usePreferencesStore.getState().speedUnit) }) : i18n.t('map.statusVehicle'),
      kind: kind === 'staying' || kind === 'walking' || kind === 'bicycle' ? 'car' : kind,
    };
  }
  if (!status) return null;
  // 측정 시각 표시 (설계서 13장): 2분 넘은 위치면 '· 3분 전'
  if (updatedAt && Date.now() - new Date(updatedAt).getTime() > 2 * 60_000) {
    return { ...status, text: i18n.t('map.statusAgo', { text: status.text, ago: formatRelativeTime(updatedAt) }) };
  }
  return status;
}

function legacyText({ activity, speedKmh, stayedSince, moving, updatedAt, contactState, lastContactAt }: StatusInput): MovementStatus | null {
  // 30분 넘게 지난 위치는 주황 '위치 오래됨 · N시간 전' (12-04 이동수신 보고서 문제 6).
  // 서버가 연락 상태를 주면(새 서버) 위에서 이미 판단했으므로 위치 시각으로는 보지 않습니다
  if (!contactState && updatedAt && isLocationOutdated(updatedAt)) return { text: outdatedLabel(updatedAt), kind: 'staying', outdated: true };
  const speed = speedKmh ?? null;
  const movingBySpeed = speed != null && speed >= MOVING_SPEED_KMH;
  const walking = activity === 'walking' || activity === 'on_foot';
  // 수집이 "이동 중" 이라고 했으면 활동 인식이 '정지' 여도 이동입니다 (걷기는 걷기 그림 그대로)
  const riding = activity === 'vehicle' || activity === 'bicycle' || activity === 'running' || (moving === true && !walking);
  const still = moving === false || activity === 'still' || (!activity && !movingBySpeed);

  if (walking) return { text: i18n.t('map.statusWalking'), kind: 'walking' };
  if (riding || (moving == null && !activity && movingBySpeed)) {
    // 속도를 모르면 숫자 없이 "이동중" 만
    const text = speed != null ? i18n.t('map.statusMoving', { speed: formatSpeed(speed, usePreferencesStore.getState().speedUnit) }) : i18n.t('map.statusMovingPlain');
    // 활동 인식이 "자전거" 라고 해도 그림은 속도로 고릅니다 — 자전거로 60km 는 없습니다
    // 속도를 모르는데 수집은 이동이라면 걷기보다 차일 가능성이 커서 자동차 그림
    const kind = activity === 'bicycle' && speed == null ? 'bicycle' : speed == null && moving === true ? 'car' : kindForSpeed(speed);
    return { text, kind: kind === 'staying' ? 'walking' : kind };
  }
  if (still) {
    // 체류는 마지막으로 확인된 때(위치 또는 생존 신호)까지만 셉니다. 연락이 없는 동안 숫자를 늘리지 않습니다
    // (통합설계안 검토 수정 ②: 19:00 도착 → 19:15 확인 '15분' → 19:30 확인 '30분')
    const minutes = stayedMinutes(stayedSince, latest(updatedAt, lastContactAt));
    // 막 멈춘 사람에게 "같은 자리에서 0분" 은 말이 안 됩니다
    const text = minutes != null && minutes >= 1 ? i18n.t('map.statusStaying', { duration: formatDuration(minutes) }) : i18n.t('map.statusStill');
    return { text, kind: 'staying' };
  }
  return null;
}

/** 두 시각 중 늦은 것 (ISO). 둘 다 없으면 null */
function latest(a?: string | null, b?: string | null): string | null {
  const ta = a ? new Date(a).getTime() : NaN;
  const tb = b ? new Date(b).getTime() : NaN;
  if (Number.isNaN(ta)) return Number.isNaN(tb) ? null : b!;
  if (Number.isNaN(tb)) return a!;
  return ta >= tb ? a! : b!;
}

/** stayedSince 부터 until(없으면 지금)까지 몇 분. until 이 지금보다 뒤면 지금까지 */
function stayedMinutes(stayedSince?: string | null, until?: string | null): number | null {
  if (!stayedSince) return null;
  const since = new Date(stayedSince).getTime();
  if (Number.isNaN(since)) return null;
  const untilMs = until ? new Date(until).getTime() : NaN;
  const end = Number.isNaN(untilMs) ? Date.now() : Math.min(Date.now(), untilMs);
  return Math.max(0, Math.floor((end - since) / 60_000));
}

/**
 * 100분 → "1시간 40분" (디자인 문구 그대로).
 * 하루가 넘으면 일로: 1500분 → "1일 1시간", 3일부터는 "34일" (12-29 대표 화면 '같은 자리에서 824시간 34분')
 */
export function formatDuration(minutes: number): string {
  if (minutes >= 24 * 60) {
    const days = Math.floor(minutes / (24 * 60));
    const hours = Math.floor((minutes % (24 * 60)) / 60);
    if (days >= 3 || hours === 0) return i18n.t('map.durationDays', { days });
    return i18n.t('map.durationDaysHours', { days, hours });
  }
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return i18n.t('map.durationMinutes', { minutes: m });
  if (m === 0) return i18n.t('map.durationHours', { hours: h });
  return i18n.t('map.durationHoursMinutes', { hours: h, minutes: m });
}
