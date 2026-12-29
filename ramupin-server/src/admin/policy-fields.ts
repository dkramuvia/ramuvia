import { HttpStatus } from '@nestjs/common';
import { z } from 'zod';

import { appError, parseInput } from '../common/app-error.js';

/**
 * 관리자 화면에서 바꿀 수 있는 정책 항목.
 *
 * 여기 정의가 곧 화면입니다. 항목을 추가하면 관리자 화면에도 자동으로 나타납니다.
 * WBS 2.1(수치 하드코딩 금지)에 따라, 앱은 이 값을 서버에서 받아서 씁니다.
 */

export interface PolicyField {
  key: string;
  label: string;
  /** 화면에 같이 보여 줄 설명 */
  help: string;
  group: string;
  type: 'seconds' | 'count' | 'megabytes' | 'percent' | 'meters' | 'days' | 'degrees' | 'kmh' | 'choice' | 'switch';
  min?: number;
  max?: number;
  choices?: { value: string; label: string }[];
}

export const POLICY_FIELDS: PolicyField[] = [
  {
    key: 'gpsIntervalMovingSec',
    label: '이동 중 확인 주기',
    help: '밖에서 걷거나 차를 탈 때. 짧을수록 경로가 촘촘해지고 배터리를 더 씁니다.',
    group: '위치 수집',
    type: 'seconds',
    min: 5,
    max: 600,
  },
  {
    key: 'gpsIntervalStillSec',
    label: '머무는 중 확인 주기',
    help: '한자리에 있을 때. 이상징후 판정 기준이 30분·12·24·48시간이라 짧게 할 이유가 적습니다. 하루의 대부분이 이 구간이라 서버 비용에 가장 큰 영향을 줍니다.',
    group: '위치 수집',
    type: 'seconds',
    min: 10,
    max: 1800,
  },
  {
    key: 'uploadIntervalSec',
    label: '서버 전송 주기',
    help: '모아 둔 위치를 보내는 간격. 확인 주기와 따로 둬서 서버 요청 수를 줄입니다. 길게 하면 보호자 화면이 그만큼 늦게 갱신됩니다.',
    group: '위치 수집',
    type: 'seconds',
    min: 10,
    max: 900,
  },
  {
    key: 'policyRefreshSec',
    label: '설정 확인 주기',
    help: '앱이 닫혀 있어도 이 간격마다 서버 설정을 다시 받습니다. 여기서 주기를 바꾸면 이 시간 안에 모든 폰에 적용됩니다. 짧을수록 빨리 반영되지만 서버 요청이 늘어납니다.',
    group: '위치 수집',
    type: 'seconds',
    min: 60,
    max: 3600,
  },
  {
    key: 'lowBatteryPercent',
    label: '저전력 전환 배터리',
    help: '배터리가 이 값 아래로 내려가면 수집을 느슨하게 바꿔 전화기가 더 오래 버티게 합니다. 충전 중에는 해당 없습니다. GPS 보고서 기준 20%.',
    group: '위치 수집',
    type: 'percent',
    min: 5,
    max: 50,
  },
  {
    key: 'moveDistanceM',
    label: '이동 중 최소 이동 거리',
    help: '이동 중에 직전 위치에서 이만큼 움직여야 기록합니다. 신호 대기처럼 길에 서 있을 때 같은 자리를 반복 저장하지 않습니다. 0 이면 거리와 무관하게 시간만 봅니다. GPS 보고서 권장 50~100m.',
    group: '위치 수집',
    type: 'meters',
    min: 0,
    max: 500,
  },
  {
    key: 'placeLimit',
    label: '장소 등록 수',
    help: '즐겨찾기와 안전지역을 합친 장소 수입니다.',
    group: '제한',
    type: 'count',
    min: 0,
    max: 500,
  },
  {
    key: 'geofenceAlertLimit',
    label: '안전지역(드나들 때 알림) 수',
    help: '등록한 장소 중 드나들 때 친구에게 알림을 켤 수 있는 곳의 수입니다. 0 이면 알림을 쓸 수 없습니다.',
    group: '제한',
    type: 'count',
    min: 0,
    max: 500,
  },
  {
    key: 'scheduledMessageRecipientLimit',
    // 12-15 대표 피그마: 받는 사람 수가 아니라 예약 메시지 개수로 셉니다 (키 이름은 예전 그대로)
    label: '예약 메시지 수',
    help: '아직 보내지 않은 예약 메시지(매일 반복 포함) 개수입니다. 받는 사람이 같아도 하나씩 셉니다.',
    group: '제한',
    type: 'count',
    min: 0,
    max: 200,
  },
  { key: 'sosRecipientLimit', label: 'SOS 수신인 수', help: '', group: '제한', type: 'count', min: 0, max: 200 },
  { key: 'photoStorageMb', label: '사진 공유 용량', help: '0 이면 사용할 수 없습니다.', group: '제한', type: 'megabytes', min: 0, max: 102400 },
  {
    key: 'rawLocationRetentionDays',
    label: '원본 좌표 보관 기간',
    help: '받은 위치 좌표 원본을 이 기간만 두고 매일 지웁니다 (12-10 대표 결정 7일). 지우기 전에 머문 곳·이동 경로로 요약해 두므로 동선은 아래 위치 기록 보관 기간만큼 볼 수 있습니다. 지운 원본은 되살릴 수 없습니다.',
    group: '제한',
    type: 'days',
    min: 1,
    max: 365,
  },
  {
    key: 'locationRetentionDays',
    label: '위치 기록 보관 기간',
    help: '이동 경로와 머문 곳을 이 기간만 보관하고 지난 것은 매일 지웁니다. 지운 기록은 되살릴 수 없습니다. SOS·안전지역 드나든 기록은 따로 남습니다.',
    group: '제한',
    type: 'days',
    min: 1,
    max: 365,
  },
  {
    key: 'ads',
    label: '광고',
    help: '',
    group: '기능',
    type: 'choice',
    choices: [
      { value: 'none', label: '없음' },
      { value: 'banner', label: '배너만' },
      { value: 'banner+fullscreen', label: '배너 + 전면' },
    ],
  },
  { key: 'features.premiumMap', label: '프리미엄 지도', help: '국내에서 네이버 지도·거리뷰를 씁니다.', group: '기능', type: 'switch' },
  {
    key: 'features.overseasMap',
    label: '해외 지도 (Mapbox)',
    help: '해외에 있을 때 Mapbox 를 씁니다. 지도를 띄울 때마다 과금되므로 유료 등급만 켜세요. 꺼져 있으면 해외에서 구글 지도가 나옵니다.',
    group: '기능',
    type: 'switch',
  },
  { key: 'features.trafficWeather', label: '교통·날씨', help: '', group: '기능', type: 'switch' },
  { key: 'features.speedingAlert', label: '과속 경고', help: '', group: '기능', type: 'switch' },
  { key: 'features.governmentEmergency', label: '재난 문자', help: '', group: '기능', type: 'switch' },
  {
    key: 'features.sosSms',
    label: 'SOS 비회원 문자',
    help: 'SOS 때 비회원 연락처에 서버가 문자(알리고)로 위치 링크를 보냅니다. 문자 요금이 나갑니다. 국내 휴대폰 번호만.',
    group: '기능',
    type: 'switch',
  },
  {
    key: 'sosSmsMaxPerEvent',
    label: 'SOS 한 번에 보낼 문자 수',
    help: '문자 비용 한도입니다. SOS 수신인 수 안에서 이만큼까지만 보냅니다.',
    group: '제한',
    type: 'count',
    min: 0,
    max: 20,
  },
  { key: 'engine.stationaryGeofenceRadiusM', label: '정지 지점 울타리 반경', help: '멈춘 자리 둘레에 OS 지오펜스를 칩니다. 벗어나면 출발 확인을 시작합니다.', group: '위치 엔진 (설계서 12-09)', type: 'meters', min: 100, max: 200 },
  { key: 'engine.heartbeatIntervalSec', label: '생존 신호 주기', help: '머무는 동안 위치 없이 보내는 작은 신호. 갱신 지연 = 이 값 × 2.', group: '위치 엔진 (설계서 12-09)', type: 'seconds', min: 1800, max: 3600 },
  { key: 'engine.motionCheckTimeoutSec', label: '출발 확인 최대 시간', help: '움직임 신호가 오면 이 시간 동안만 GPS 를 켜 진짜 출발인지 봅니다.', group: '위치 엔진 (설계서 12-09)', type: 'seconds', min: 20, max: 60 },
  { key: 'engine.departMinDistanceM', label: '출발 판정 최소 거리', help: '두 좌표 정확도 합이 더 크면 그 값을 씁니다.', group: '위치 엔진 (설계서 12-09)', type: 'meters', min: 30, max: 60 },
  { key: 'engine.sendDistanceWalkM', label: '전송 거리 · 걷기', help: '', group: '위치 엔진 (설계서 12-09)', type: 'meters', min: 30, max: 50 },
  { key: 'engine.sendDistanceBikeM', label: '전송 거리 · 자전거', help: '', group: '위치 엔진 (설계서 12-09)', type: 'meters', min: 80, max: 150 },
  { key: 'engine.sendDistanceVehicleLowM', label: '전송 거리 · 차량 60km/h 미만', help: '', group: '위치 엔진 (설계서 12-09)', type: 'meters', min: 80, max: 200 },
  { key: 'engine.sendDistanceVehicleHighM', label: '전송 거리 · 차량 60km/h 이상', help: '', group: '위치 엔진 (설계서 12-09)', type: 'meters', min: 300, max: 500 },
  { key: 'engine.headingChangeDeg', label: '방향 변화 전송 기준', help: '마지막 전송 뒤 20m 넘게 움직였을 때만 봅니다.', group: '위치 엔진 (설계서 12-09)', type: 'degrees', min: 25, max: 45 },
  { key: 'engine.maxNoUpdateMovingSec', label: '이동 중 최대 무갱신 시간', help: '거리 기준에 못 미쳐도 이 시간이 지나면 보냅니다.', group: '위치 엔진 (설계서 12-09)', type: 'seconds', min: 60, max: 180 },
  { key: 'engine.batchIntervalSec', label: '묶음 전송 주기', help: '보는 친구가 없을 때 이동 좌표를 모아 보내는 간격.', group: '위치 엔진 (설계서 12-09)', type: 'seconds', min: 60, max: 120 },
  { key: 'engine.stopSpeedKmh', label: '정지 확인 시작 속도', help: '이 속도보다 느린 상태가 아래 시간만큼 이어지면 정지 확인 (설계서 0.5m/s).', group: '위치 엔진 (설계서 12-09)', type: 'kmh', min: 1, max: 5 },
  { key: 'engine.stopSpeedDurationSec', label: '저속 지속 시간', help: '', group: '위치 엔진 (설계서 12-09)', type: 'seconds', min: 10, max: 120 },
  { key: 'engine.stopConfirmWalkSec', label: '정지 확정 시간 · 걷기', help: '', group: '위치 엔진 (설계서 12-09)', type: 'seconds', min: 60, max: 120 },
  { key: 'engine.stopConfirmVehicleSec', label: '정지 확정 시간 · 차량', help: '신호 대기에서 정지로 잡히지 않게 길게.', group: '위치 엔진 (설계서 12-09)', type: 'seconds', min: 150, max: 300 },
  { key: 'engine.stopRadiusM', label: '정지 판정 반경', help: '', group: '위치 엔진 (설계서 12-09)', type: 'meters', min: 30, max: 80 },
  { key: 'engine.liveIntervalSec', label: '실시간 보기 간격', help: '친구가 지도를 보는 동안의 위치 간격.', group: '위치 엔진 (설계서 12-09)', type: 'seconds', min: 3, max: 10 },
  { key: 'engine.liveMaxDurationSec', label: '실시간 보기 1회 최대 시간', help: '', group: '위치 엔진 (설계서 12-09)', type: 'seconds', min: 180, max: 600 },
  { key: 'engine.liveKeepaliveSec', label: '실시간 보기 연장 요청 주기', help: '', group: '위치 엔진 (설계서 12-09)', type: 'seconds', min: 30, max: 120 },
  { key: 'engine.accuracyRejectM', label: '이동 중 버리는 정확도', help: '이보다 나쁜 좌표는 보내지 않습니다 (2분 동안 더 나은 값이 없으면 예외).', group: '위치 엔진 (설계서 12-09)', type: 'meters', min: 50, max: 150 },
  { key: 'engine.speedOutlierKmh', label: '튀는 값 속도', help: '직전 좌표 대비 이보다 빠르면 현재 위치에 반영하지 않습니다.', group: '위치 엔진 (설계서 12-09)', type: 'kmh', min: 150, max: 1000 },
  { key: 'engine.noContactSec', label: '연락 확인 필요 기준', help: '마지막 통신 뒤 이 시간이 지나면 연락 확인 필요.', group: '위치 엔진 (설계서 12-09)', type: 'seconds', min: 1800, max: 86400 },
];

const FIELD_BY_KEY = new Map(POLICY_FIELDS.map((f) => [f.key, f]));

/**
 * 화면에서 온 값 검사. 정의에 없는 키는 버리고, 남는 것이 없으면 400 입니다.
 * 범위를 벗어난 값은 400 으로 돌려보냅니다 (수집 주기를 0 이나 하루로 넣는 사고 방지).
 */
export function parsePolicyPatch(input: unknown): Record<string, unknown> {
  const raw = parseInput(z.record(z.string(), z.unknown()), input);
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const field = FIELD_BY_KEY.get(key);
    if (!field) continue;
    patch[key] = parseInput(schemaFor(field), value);
  }
  // 아는 항목이 하나도 없으면 거절합니다. 그냥 두면 빈 예외와 빈 변경 이력이 쌓였습니다 (10-12 자동 시험)
  if (Object.keys(patch).length === 0) throw appError(HttpStatus.BAD_REQUEST, 'NO_POLICY_FIELDS', '바꿀 항목이 없습니다');
  return patch;
}

function schemaFor(field: PolicyField): z.ZodType<unknown> {
  if (field.type === 'switch') return z.boolean();
  if (field.type === 'choice') return z.enum(field.choices!.map((c) => c.value) as [string, ...string[]]);
  return z
    .number()
    .int()
    .min(field.min ?? 0)
    .max(field.max ?? Number.MAX_SAFE_INTEGER);
}

/** 'features.premiumMap' 같은 점 표기를 중첩 객체에 반영 */
export function applyPatch(policy: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const next = structuredClone(policy);
  for (const [key, value] of Object.entries(patch)) {
    const path = key.split('.');
    let cursor = next;
    for (const segment of path.slice(0, -1)) {
      if (typeof cursor[segment] !== 'object' || cursor[segment] === null) cursor[segment] = {};
      cursor = cursor[segment] as Record<string, unknown>;
    }
    cursor[path[path.length - 1]] = value;
  }
  return next;
}
