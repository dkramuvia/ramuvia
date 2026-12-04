import i18n from '@/i18n';
import { formatRelativeTime } from '@/utils/time';

/**
 * 친구 위치가 이보다 오래되면 '위치 오래됨' 으로 눈에 띄게 보여 줍니다.
 * 12-04 이동수신 보고서 문제 6: 몇 시간 전 위치가 회색 "N시간 전" 으로만 보여 지금 위치로 오해했습니다
 */
const STALE_LOCATION_MS = 30 * 60_000;

/** 경고색 (배터리 '보통' 신호와 같은 주황 계열. 라이트·다크 지도 모두에서 읽힙니다) */
export const STALE_LOCATION_COLOR = '#F08C00';

export function isLocationOutdated(updatedAt: string | undefined, now = Date.now()): boolean {
  if (!updatedAt) return false;
  const at = new Date(updatedAt).getTime();
  return !Number.isNaN(at) && now - at > STALE_LOCATION_MS;
}

/** "위치 오래됨 · 3시간 전" */
export function outdatedLabel(updatedAt: string): string {
  return i18n.t('map.locationOutdated', { ago: formatRelativeTime(updatedAt) });
}
