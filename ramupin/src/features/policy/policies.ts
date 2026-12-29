import i18n from '@/i18n';
import type { PlanId } from '@/types/models';

/**
 * **시연용 스위치 — 중간 시연(2026-11-27) 뒤에는 `false` 로 되돌려야 합니다.**
 *
 * 켜면 지도 세 가지(OS·네이버·MapBox)를 등급과 상관없이 모두 고를 수 있고,
 * 국내에서도 MapBox 가 뜹니다. 평소에는
 *   - 네이버 = 플래티넘 이상
 *   - MapBox = 해외에서 자동으로만 (지도를 띄울 때마다 과금됩니다)
 * 입니다.
 *
 * 등급 정책 자체(서버 `config.plan_policies`)는 건드리지 않습니다. 여기 한 줄만 끄면
 * 원래 제한으로 돌아갑니다. 지도 말고 다른 유료 기능(교통·날씨, 과속 경고,
 * 관공서 긴급 전송)은 그대로 잠겨 있습니다.
 */
export const DEMO_UNLOCK_MAPS = true;

/** 화면에 보여 주는 등급 이름 ("0000 플랜부터 이용 가능"). 앱 언어를 따라 읽을 때마다 번역합니다 */
export const PLAN_NAMES = {} as Readonly<Record<PlanId, string>>;
for (const id of ['basic', 'platinum', 'trinity', 'care', 'guardian'] satisfies PlanId[]) {
  Object.defineProperty(PLAN_NAMES, id, { get: () => i18n.t(`planNames.${id}`), enumerable: true });
}

/**
 * 등급별 제한값·기능 (WBS 2.1: 수치 하드코딩 금지 → 서버 정책 API 로 내려받음).
 * 여기 값은 서버 연동 전까지 쓰는 목업이며, 피그마 결제 플랜 화면 기준입니다.
 * 요금 등급 체계는 기획 확정 전 (docs/wbs-check.md §2-1)
 */
export interface PlanPolicy {
  planId: PlanId;
  /** 이동 중 위치 확인 주기(초). 09-18: 무료 15초, 유료 10초 */
  gpsIntervalMovingSec: number;
  /**
   * 머무는 중 위치 확인 주기(초). 09-18 협의: 60초.
   * 이상징후 판정 기준이 전부 시간 단위(30분·12·24·48시간)라 촘촘히 찍어도 얻는 게 없습니다.
   */
  gpsIntervalStillSec: number;
  /** 이 값(%) 이하로 내려가면 저전력 수집으로 바꿉니다. GPS 보고서 2-1: 20% */
  lowBatteryPercent: number;
  /**
   * 이동 중, 직전 점에서 이만큼(m) 못 움직였으면 건너뜁니다. GPS 보고서 2-2: 50~100m.
   * 0 이면 거리 조건 없이 시간만 봅니다.
   */
  moveDistanceM: number;
  /** 앱이 닫혀 있어도 서버 정책을 다시 받는 주기(초). 관리자 변경이 이 안에 적용됩니다 (10-13) */
  policyRefreshSec: number;
  /** 모아서 서버로 보내는 주기(초). 확인 주기와 분리해 서버 요청 수를 줄입니다. 09-18 대표 결정: 60초 */
  uploadIntervalSec: number;
  /** 장소 등록 수 — 즐겨찾기와 안심존을 합친 수 (10-26 대표님: 한도 통합) */
  placeLimit: number;
  /** 그중 드나들 때 알림을 켤 수 있는 장소(=안심존) 수. 0 이면 알림을 못 씁니다 */
  geofenceAlertLimit: number;
  /** 예약 메시지 개수 한도 (12-15 대표 피그마: 받는 사람 수가 아니라 아직 갈 메시지 수. 키 이름은 예전 그대로) */
  scheduledMessageRecipientLimit: number;
  sosRecipientLimit: number;
  /** 사진 공유 용량(MB), 0 = 불가 */
  photoStorageMb: number;
  /** 위치 기록(이동 경로·머문 곳) 보관 일수. 지난 것은 서버가 매일 지웁니다 (10-26 대표님) */
  locationRetentionDays: number;
  ads: 'none' | 'banner' | 'banner+fullscreen';
  features: {
    premiumMap: boolean;
    /** 해외에서 Mapbox 지도. 09-18 대표 결정: 유료 등급만 (지도 로드 건당 과금) */
    overseasMap: boolean;
    trafficWeather: boolean;
    speedingAlert: boolean;
    governmentEmergency: boolean;
    /** SOS 때 비회원 연락처에 서버가 문자 발송 (보완 4.4, 플래티넘부터) */
    sosSms: boolean;
  };
}

const base = {
  gpsIntervalMovingSec: 15,
  gpsIntervalStillSec: 60,
  uploadIntervalSec: 60,
  lowBatteryPercent: 20,
  moveDistanceM: 75,
  policyRefreshSec: 120,
  placeLimit: 5,
  geofenceAlertLimit: 2,
  scheduledMessageRecipientLimit: 2,
  sosRecipientLimit: 1,
  photoStorageMb: 300,
  locationRetentionDays: 7,
  ads: 'banner+fullscreen',
  features: { premiumMap: false, overseasMap: false, trafficWeather: false, speedingAlert: false, governmentEmergency: false, sosSms: false },
} satisfies Omit<PlanPolicy, 'planId'>;

export const MOCK_POLICIES: Record<PlanId, PlanPolicy> = {
  basic: { planId: 'basic', ...base },
  platinum: {
    planId: 'platinum',
    ...base,
    gpsIntervalMovingSec: 15,
    placeLimit: 20,
    geofenceAlertLimit: 5,
    scheduledMessageRecipientLimit: 10,
    sosRecipientLimit: 3,
    photoStorageMb: 1024,
    locationRetentionDays: 15,
    ads: 'none',
    features: { premiumMap: true, overseasMap: true, trafficWeather: true, speedingAlert: true, governmentEmergency: true, sosSms: true },
  },
  trinity: {
    planId: 'trinity',
    ...base,
    gpsIntervalMovingSec: 15,
    placeLimit: 50,
    geofenceAlertLimit: 10,
    scheduledMessageRecipientLimit: 30,
    sosRecipientLimit: 20,
    photoStorageMb: 5120,
    locationRetentionDays: 30,
    ads: 'none',
    features: { premiumMap: true, overseasMap: true, trafficWeather: true, speedingAlert: true, governmentEmergency: true, sosSms: true },
  },
  care: {
    planId: 'care',
    ...base,
    gpsIntervalMovingSec: 15,
    placeLimit: 10,
    geofenceAlertLimit: 10,
    scheduledMessageRecipientLimit: 3,
    sosRecipientLimit: 5,
    locationRetentionDays: 15,
    ads: 'none',
    features: { premiumMap: false, overseasMap: false, trafficWeather: true, speedingAlert: false, governmentEmergency: true, sosSms: false },
  },
  guardian: {
    planId: 'guardian',
    ...base,
    placeLimit: 10,
    geofenceAlertLimit: 3,
    scheduledMessageRecipientLimit: 1,
    sosRecipientLimit: 1,
    photoStorageMb: 0,
    locationRetentionDays: 15,
    features: { ...base.features, governmentEmergency: true },
  },
};

/** 무료 체험(1개월)·유료 전환 안내에 쓰는 "이 기능이 열리는 최소 플랜" */
export const FEATURE_MIN_PLAN: Record<keyof PlanPolicy['features'], PlanId> = {
  premiumMap: 'platinum',
  overseasMap: 'platinum',
  trafficWeather: 'platinum',
  speedingAlert: 'platinum',
  governmentEmergency: 'care',
  sosSms: 'platinum',
};
