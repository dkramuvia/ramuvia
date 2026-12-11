import { create } from 'zustand';

import { queryClient } from '@/api/queryClient';
import { inbox } from '@/db/inbox';
import i18n from '@/i18n';
import type { HistoryCategory, HistoryEventType, SharedPlace } from '@/types/models';

/** 피그마 [설정 2 > 알림] 긴급 팝업 6종 */
export type AlertPopupPayload =
  /**
   * status 'resolved'(안전함) · 'cancelled'(취소): 끝난 SOS 를 보여 줄 때. 전화 버튼 없이 [확인]만 (대표 리포트 4차).
   * endedAt = 안전 알림·취소 시각, sentAt = 원래 SOS 를 보낸 시각
   */
  | { kind: 'sos'; sosId?: string; name: string; avatarUrl?: string; place: SharedPlace; sentAt: string; hasVoice: boolean; altitude?: number; phone?: string; status?: 'sent' | 'resolved' | 'cancelled'; endedAt?: string }
  | { kind: 'dangerZone'; zoneName: string; place: SharedPlace }
  // null = 모름 (히스토리에서 다시 열 때 값이 없는 경우. 화면에는 '정보 없음')
  // asOf: 히스토리에서 다시 열 때 그 알림 시각. 끊긴 시간을 지금이 아니라 그때 기준으로 보여 줍니다
  // stayed: 끊기기 전에 한자리에 오래 있었음 (서버 갈래 no_signal_still). '같은 자리에 있어요' 로 보여 줍니다
  | { kind: 'gpsLost'; name: string; place: SharedPlace | null; lastSeenAt: string; asOf?: string; stayed?: boolean }
  | { kind: 'batteryLow'; name: string; level: number | null; minutesLeft: number | null }
  | { kind: 'noMovement'; name: string; hours: number | null }
  | { kind: 'speeding'; speedKmh: number };

/** 피그마 앱 안 알림 카드 (100m 반경 친구 접근 등) */
export type InAppCardPayload = {
  id: string;
  kind: 'nearby' | 'friendRequest' | 'arrive' | 'leave' | 'shared' | 'speeding';
  name: string;
  place?: string;
  /** 과속 카드에만. 친구가 달리고 있던 속도 */
  speedKmh?: number;
  /** 누르면 이동할 화면 */
  href?: string;
};

interface AlertState {
  popup: AlertPopupPayload | null;
  cards: InAppCardPayload[];
  /** save=false: 이미 보관함에 있는 알림을 다시 볼 때 */
  showPopup: (payload: AlertPopupPayload, save?: boolean) => void;
  dismissPopup: () => void;
  pushCard: (card: Omit<InAppCardPayload, 'id'>) => void;
  removeCard: (id: string) => void;
}

/**
 * 앱이 켜져 있을 때 받은 알림을 화면에 띄우는 곳.
 * TODO(6단계): 푸시 수신 핸들러에서 showPopup / pushCard 호출, 받은 알림은 로컬 보관함에 저장 (WBS 9.7)
 */
export const useAlertStore = create<AlertState>((set) => ({
  popup: null,
  cards: [],
  showPopup: (popup, save = true) => {
    if (save) saveToInbox(popup);
    set({ popup });
  },
  dismissPopup: () => {
    set({ popup: null });
    // 히스토리 화면이 새 보관함 내용을 다시 읽도록
    queryClient.invalidateQueries({ queryKey: ['history'] });
  },
  pushCard: (card) => {
    const id = `card-${Date.now()}`;
    saveCardToInbox(id, card);
    queryClient.invalidateQueries({ queryKey: ['history'] });
    set((s) => ({ cards: [...s.cards, { ...card, id }].slice(-3) }));
  },
  removeCard: (id) => set((s) => ({ cards: s.cards.filter((c) => c.id !== id) })),
}));

const TYPE_BY_KIND: Record<AlertPopupPayload['kind'], HistoryEventType> = {
  sos: 'sos',
  dangerZone: 'dangerZone',
  gpsLost: 'gpsLost',
  batteryLow: 'batteryLow',
  noMovement: 'noMovement',
  speeding: 'speeding',
};

/** 받은 긴급 알림은 기기 알림 보관함에 저장 (WBS 9.7) */
function saveToInbox(popup: AlertPopupPayload) {
  const t = i18n.t.bind(i18n);
  const message = (() => {
    switch (popup.kind) {
      case 'sos':
        // 끝난 SOS 를 "SOS 긴급 발신"으로 남기면 히스토리에서 긴급 화면이 다시 열립니다 (대표 리포트 4차)
        if (popup.status === 'resolved') return t('sos.resolvedPopupTitle', { name: popup.name });
        if (popup.status === 'cancelled') return t('sos.cancelledPopupTitle', { name: popup.name });
        return t('alerts.sosTitle', { name: popup.name });
      case 'dangerZone':
        return t('alerts.dangerTitle');
      case 'gpsLost':
        return t('alerts.gpsTitle', { name: popup.name });
      case 'batteryLow':
        return t('alerts.batteryTitle', { name: popup.name, level: popup.level });
      case 'noMovement':
        return t('alerts.noMovementTitle', { name: popup.name, hours: popup.hours });
      case 'speeding':
        return t('alerts.speedTitle');
    }
  })();
  try {
    inbox.add({ id: `inbox-${Date.now()}`, type: TYPE_BY_KIND[popup.kind], category: 'safety', message, createdAt: new Date().toISOString(), payload: popup });
  } catch {
    // 보관함 저장 실패가 알림 표시를 막지 않게 함
  }
}

/** 앱 안 알림 카드도 보관함에 남깁니다 (WBS 9.7) */
const CARD_TYPES: Record<InAppCardPayload['kind'], { type: HistoryEventType; category: HistoryCategory }> = {
  nearby: { type: 'nearby', category: 'place' },
  friendRequest: { type: 'friendRequest', category: 'place' },
  arrive: { type: 'geofenceArrive', category: 'place' },
  leave: { type: 'geofenceLeave', category: 'place' },
  shared: { type: 'placeShared', category: 'place' },
  // 친구 과속은 안전 쪽입니다 (장소·이동이 아닙니다)
  speeding: { type: 'speeding', category: 'safety' },
};

/** 카드에 쓰는 제목을 그대로 보관함 문구로 씁니다 (InAppCardHost 와 같은 문구) */
const CARD_TITLE_KEYS: Record<InAppCardPayload['kind'], string> = {
  nearby: 'alerts.nearbyTitle',
  friendRequest: 'alerts.requestTitle',
  arrive: 'alerts.arriveTitle',
  leave: 'alerts.leaveTitle',
  shared: 'alerts.sharedTitle',
  speeding: 'alerts.speedingFriendTitle',
};

export function saveCardToInbox(id: string, card: Omit<InAppCardPayload, 'id'>) {
  const t = i18n.t.bind(i18n);
  const { type, category } = CARD_TYPES[card.kind];
  const message = t(CARD_TITLE_KEYS[card.kind], { name: card.name, place: card.place ?? '' });
  try {
    inbox.add({ id, type, category, message, createdAt: new Date().toISOString(), payload: card });
  } catch {
    // 보관함 저장 실패가 알림 표시를 막지 않게 함
  }
}
