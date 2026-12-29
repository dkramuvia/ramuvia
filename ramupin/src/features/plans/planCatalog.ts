import { MOCK_POLICIES } from '@/features/policy/policies';
import i18n from '@/i18n';
import type { PlanId } from '@/types/models';

/**
 * 결제 플랜 화면 표시용 정보 (피그마 v2.1 결제 플랜 1015:49092 ~ 1015:50241, 10-26 대표님: 이 화면 기준).
 * 숫자는 서버 등급 정책(migrations/main/0042)과 같아야 합니다.
 * 가격·스토어 상품 ID 는 기획 확정 전 → 서버/스토어에서 받도록 교체 (WBS 3, 3.4, 11.5)
 */
export interface PlanDisplay {
  id: PlanId;
  name: string;
  englishName: string;
  free: boolean;
  /** 월 결제 가격(원). 무료 등급은 없습니다 (피그마 2026-09-28) */
  monthlyPrice?: number;
  popular?: boolean;
  /** 카드 그라데이션 (피그마 v3.1 구독 플랜 1063~1067) */
  colors: [string, string];
  /** 카드 둘레의 반투명 테두리 */
  frame: string;
  /** 비교표 바탕 */
  tint: string;
  /** 고른 칩·비교표 제목 글자 */
  accent: string;
  /** 카드가 밝아서 글자를 어둡게 쓰는지 (베이직) */
  light?: boolean;
  /** 등급 마크 (3차 리포트: 등급별 마크) */
  mark: number;
  /** 무료 등급 가격 옆 한 줄 설명 (피그마 v3.1) */
  note?: string;
  bullets: string[];
  /** TODO(7단계): Play 구독 상품 ID */
  productId?: string;
}

type PlanBase = Omit<PlanDisplay, 'name' | 'bullets' | 'note'>;

/**
 * 이름·설명은 앱 언어를 바꿀 수 있어 읽을 때마다 번역합니다 (get).
 * withNote 인 등급만 가격 옆 한 줄 설명(note)이 있습니다
 */
function localizedPlan(base: PlanBase, { withNote = false } = {}): PlanDisplay {
  const key = `plans.catalog.${base.id}`;
  const plan: PlanDisplay = {
    ...base,
    get name() {
      return i18n.t(`${key}.name`);
    },
    get bullets() {
      return i18n.t(`${key}.bullets`, { returnObjects: true }) as string[];
    },
  };
  if (withNote) Object.defineProperty(plan, 'note', { get: () => i18n.t(`${key}.note`), enumerable: true });
  return plan;
}

export const PLANS: PlanDisplay[] = [
  localizedPlan({
    id: 'basic',
    englishName: 'Basic',
    free: true,
    colors: ['#F0EDED', '#F0EDED'],
    frame: '#E2E0E0',
    tint: '#ECEEF1',
    accent: '#FF7F5E',
    light: true,
    mark: require('../../../assets/images/plan-marks/basic.png'),
  }),
  localizedPlan({
    id: 'platinum',
    englishName: 'Platinum',
    free: false,
    monthlyPrice: 5500,
    popular: true,
    colors: ['#FF9F76', '#FA6E50'],
    frame: 'rgba(255,167,130,0.5)',
    tint: '#FFE9DB',
    accent: '#FB7757',
    mark: require('../../../assets/images/plan-marks/platinum.png'),
    productId: 'ramupin_platinum',
  }),
  localizedPlan({
    id: 'trinity',
    englishName: 'Trinity',
    free: false,
    monthlyPrice: 7700,
    colors: ['#FFA0DF', '#9181FF'],
    frame: 'rgba(182,177,255,0.5)',
    tint: '#EFE6FF',
    accent: '#9181FF',
    mark: require('../../../assets/images/plan-marks/trinity.png'),
    productId: 'ramupin_trinity',
  }),
  localizedPlan(
    {
      id: 'care',
      englishName: 'Care',
      free: true,
      colors: ['#3CC28A', '#3CC28A'],
      frame: 'rgba(60,194,138,0.35)',
      tint: '#E1F6EC',
      accent: '#2E9E74',
      mark: require('../../../assets/images/plan-marks/care.png'),
    },
    { withNote: true },
  ),
  localizedPlan(
    {
      id: 'guardian',
      englishName: 'Guardian',
      free: true,
      colors: ['#3D9BFF', '#3D9BFF'],
      frame: 'rgba(61,155,255,0.35)',
      tint: '#E1F0FF',
      accent: '#FF5A3C',
      mark: require('../../../assets/images/plan-marks/guardian.png'),
    },
    { withNote: true },
  ),
];

/** 피그마 표의 GPS 전송 속도. 실제 초는 관리자가 바꾸므로 화면에는 단계로만 적습니다 (docs/plan-limits-conflict.md 3) */
const GPS_SPEED: Record<PlanId, string> = { basic: 'LOW', platinum: 'MID', trinity: 'HI', care: 'MID', guardian: 'LOW' };

/** 관공서 연락 건수 (피그마 표). 관공서 연계가 붙기 전이라 서버 정책에는 아직 없습니다 */
const GOVERNMENT_CONTACTS: Record<PlanId, number> = { basic: 1, platinum: 3, trinity: 5, care: 2, guardian: 1 };

/** 비교표 한 줄 */
type CompareRow = { label: string; value: (id: PlanId) => string | boolean };

/** 비교표 행 이름. 언어를 바꿀 수 있어 읽을 때마다 번역합니다 */
function row(key: string, value: CompareRow['value']): CompareRow {
  return {
    get label() {
      return i18n.t(`plans.compare.${key}`);
    },
    value,
  };
}

const unit = (key: 'count' | 'people' | 'cases' | 'days', value: number) => i18n.t(`plans.compare.${key}`, { value });

/** 비교표 행 (피그마 플랜 카드 아래 표와 같은 순서) */
export const COMPARE_ROWS: CompareRow[] = [
  row('ads', (id) => i18n.t(MOCK_POLICIES[id].ads === 'none' ? 'plans.compare.adsRemoved' : 'plans.compare.adsIncluded')),
  row('fullscreenAds', (id) => MOCK_POLICIES[id].ads === 'banner+fullscreen'),
  row('gpsSpeed', (id) => GPS_SPEED[id]),
  row('places', (id) => unit('count', MOCK_POLICIES[id].placeLimit)),
  row('map', (id) => (MOCK_POLICIES[id].features.premiumMap ? 'Naver/Mapbox' : i18n.t('plans.compare.osMap'))),
  // 12-15 대표 피그마: 예약 메시지는 개수 한도 (키 이름은 예전 그대로)
  row('scheduledRecipients', (id) => unit('count', MOCK_POLICIES[id].scheduledMessageRecipientLimit)),
  row('sosRecipients', (id) => unit('people', MOCK_POLICIES[id].sosRecipientLimit)),
  row('government', (id) => unit('cases', GOVERNMENT_CONTACTS[id])),
  row('geofenceAlerts', (id) => (MOCK_POLICIES[id].geofenceAlertLimit ? unit('count', MOCK_POLICIES[id].geofenceAlertLimit) : false)),
  row('photoStorage', (id) => formatStorage(MOCK_POLICIES[id].photoStorageMb)),
  row('speedingAlert', (id) => MOCK_POLICIES[id].features.speedingAlert),
  row('retention', (id) => unit('days', MOCK_POLICIES[id].locationRetentionDays)),
];

function formatStorage(mb: number): string | boolean {
  if (!mb) return false;
  return storageLevel(mb);
}

/**
 * 사진 공유 용량은 단계 글자로만 적습니다 (피그마 v3.3 대표 메모: 숫자로 정하면 나중에 바꾸기 어렵다).
 * 실제 한도(MB)는 서버 정책 photoStorageMb 그대로입니다
 */
export function storageLevel(mb: number): 'SMALL' | 'MEDIUM' | 'LARGE' {
  if (mb >= 5120) return 'LARGE';
  if (mb >= 1024) return 'MEDIUM';
  return 'SMALL';
}

/**
 * 화면에 보여 줄 가격 (피그마 2026-09-28).
 *
 * 연간은 **10% 싼 값을 12개월로 나눈 월 가격**을 보여 줍니다
 * (피그마 v2.1 플래티넘: 월 5,500원).
 *
 * TODO(7단계): 스토어(구글 플레이)에 등록한 가격 문자열로 교체.
 *   나라마다 통화가 다르고, 스토어가 정한 값과 다르면 심사에서 문제가 됩니다.
 */
export function priceText(plan: PlanDisplay, yearly: boolean): string {
  if (plan.free) return i18n.t('plans.priceFree');
  if (!plan.monthlyPrice) return i18n.t('plans.priceSoon');
  if (!yearly) return i18n.t('plans.priceWon', { price: plan.monthlyPrice.toLocaleString('ko-KR') });
  return i18n.t('plans.priceMonthlyWon', { price: Math.round((plan.monthlyPrice * 12 * (1 - YEARLY_DISCOUNT)) / 12).toLocaleString('ko-KR') });
}

/** 연간 결제 할인 10% (3차 리포트·피그마 v3.1 '연간 -10% off') */
export const YEARLY_DISCOUNT = 0.1;

/** 연간 결제 총액 */
export function yearlyTotalText(plan: PlanDisplay): string | null {
  if (plan.free || !plan.monthlyPrice) return null;
  return i18n.t('plans.priceYearlyWon', { price: Math.round(plan.monthlyPrice * 12 * (1 - YEARLY_DISCOUNT)).toLocaleString('ko-KR') });
}
