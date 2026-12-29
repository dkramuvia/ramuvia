import * as Notifications from 'expo-notifications';
import Storage from 'expo-sqlite/kv-store';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

/**
 * 받은 예약 메시지·안심존 알림을 화면에 띄우는 곳 (12-11 대표 에러리포트).
 *
 * 예전에는 알림 소리만 나고 내용은 히스토리에 들어가야 볼 수 있었습니다. 알림 창에서 지우면 그대로 사라졌습니다.
 * 피그마 흐름 세 가지:
 *   1. 앱을 보고 있을 때 오면 → 위쪽 배너 "메시지가 왔어요 [확인][닫기]". 확인 → 내용 창, 닫기 → 지도에 편지 아이콘
 *   2. 앱이 꺼져 있을 때 왔으면 → 앱을 열면 지도에 편지 아이콘. 누르면 내용 창
 *   3. 알림을 누르면 → 내용 창 바로
 * 내용 창을 닫으면 읽은 것으로 보고 편지 아이콘에서 빠집니다. 알림 창에 남은 그 알림도 지웁니다.
 * 읽지 않은 것은 앱을 껐다 켜도 남습니다.
 */

export interface IncomingMessage {
  /** 예약 메시지는 서버 알림 내역 id 와 같습니다 (scheduled-…). 푸시·서버 내역에서 같은 것이 두 번 들어오지 않게 */
  id: string;
  kind: 'scheduled' | 'geofence';
  /** 예약 메시지 제목. 안심존은 비움 */
  title: string;
  /** 예약 메시지 내용, 안심존은 "OO님이 '집' 안심존에 도착했습니다" */
  body: string;
  /** 보낸 친구 (안심존은 드나든 친구). 예전 서버는 보내지 않습니다 */
  senderName?: string;
  /** 보낸(드나든) 시각 ISO */
  at: string;
  /** 소리로 읽기가 켜진 예약 메시지 */
  tts?: boolean;
  /** 알림 창에 떠 있는 그 알림. 읽으면 함께 지웁니다 */
  notificationId?: string;
}

/** 'banner': 보는 중에 옴 → 위쪽 배너, 'open': 알림을 누름 → 내용 창 바로, 'quiet': 편지 아이콘만 */
export type ReceiveMode = 'banner' | 'open' | 'quiet';

interface MessageState {
  /** 아직 읽지 않은 것. 오래된 것부터 */
  unread: IncomingMessage[];
  /** 읽은 id (최근 것만). 서버 내역을 다시 가져와도 다시 띄우지 않게 */
  readIds: string[];
  /** 서버 내역에서 여기까지는 가져왔음 (ISO). 처음 깔았을 때는 그 시각부터 — 예전 메시지가 한꺼번에 뜨지 않게 */
  fetchedUntil: string | null;
  /** 내용 창을 띄우는 중 */
  open: boolean;
  /** 위쪽 배너를 띄우는 중 */
  banner: boolean;
  receive: (message: IncomingMessage, mode: ReceiveMode) => void;
  openPopup: () => void;
  closeBanner: () => void;
  /** 지금 보여 주는 것(맨 앞)을 읽음으로. 남은 게 있으면 창은 다음 것을 보여 줍니다 */
  readCurrent: () => void;
  /** 뒤로 가기로 창을 닫음. 지금 보던 것만 읽음, 남은 것은 편지 아이콘으로 */
  closePopup: () => void;
  /** 히스토리에서 열어 본 것을 읽음으로 (12-15 대표 피그마: 내용을 보면 NEW 가 사라짐) */
  markRead: (id: string) => void;
  setFetchedUntil: (iso: string) => void;
}

const READ_IDS_KEPT = 300;

export const useMessageStore = create<MessageState>()(
  persist(
    (set, get) => ({
      unread: [],
      readIds: [],
      fetchedUntil: null,
      open: false,
      banner: false,
      receive: (message, mode) => {
        const { unread, readIds, open } = get();
        const existing = unread.find((m) => m.id === message.id);
        if (readIds.includes(message.id)) {
          // 12-15 대표 피그마 (13191:6150): 앱 아이콘 숫자는 10 인데 메시지 창에는 2개뿐이었습니다.
          // 이미 읽은 것의 알림이 알림 창에 그대로 남아(서버 내역으로 먼저 읽음 등) 아이콘 숫자로만 쌓였습니다. 읽은 것은 지웁니다
          if (message.notificationId) void Notifications.dismissNotificationAsync(message.notificationId).catch(() => undefined);
          return;
        }
        if (existing) {
          // 서버 내역으로 먼저 들어온 것에 알림 id·보낸 사람이 나중에 붙을 수 있습니다
          set({ unread: unread.map((m) => (m.id === message.id ? { ...m, ...dropEmpty(message) } : m)) });
        } else {
          set({ unread: [...unread, message].sort((a, b) => a.at.localeCompare(b.at)) });
        }
        if (mode === 'open') set({ open: true, banner: false });
        else if (mode === 'banner' && !open) set({ banner: true });
      },
      openPopup: () => {
        if (get().unread.length > 0) set({ open: true, banner: false });
      },
      closeBanner: () => set({ banner: false }),
      readCurrent: () => {
        const [current, ...rest] = get().unread;
        if (!current) return;
        if (current.notificationId) void Notifications.dismissNotificationAsync(current.notificationId).catch(() => undefined);
        set((s) => ({ unread: rest, readIds: [...s.readIds, current.id].slice(-READ_IDS_KEPT), open: s.open && rest.length > 0 }));
      },
      closePopup: () => {
        get().readCurrent();
        set({ open: false });
      },
      markRead: (id) => {
        const { unread, open } = get();
        const target = unread.find((m) => m.id === id);
        if (!target) return;
        // 창에 띄우고 있는 맨 앞 것이면 창 쪽 읽음과 같게 (다음 것을 보여 주거나 닫음)
        if (open && unread[0]?.id === id) {
          get().readCurrent();
          return;
        }
        if (target.notificationId) void Notifications.dismissNotificationAsync(target.notificationId).catch(() => undefined);
        set((s) => ({ unread: s.unread.filter((m) => m.id !== id), readIds: [...s.readIds, id].slice(-READ_IDS_KEPT) }));
      },
      setFetchedUntil: (iso) => set({ fetchedUntil: iso }),
    }),
    {
      name: 'incoming-messages',
      storage: createJSONStorage(() => Storage),
      // 창·배너는 앱을 다시 켜면 닫힌 채로 (편지 아이콘으로 남습니다)
      partialize: (s) => ({ unread: s.unread, readIds: s.readIds, fetchedUntil: s.fetchedUntil }),
    },
  ),
);

/** 값이 있는 칸만 (나중에 들어온 쪽의 빈 칸이 먼저 있던 값을 지우지 않게) */
function dropEmpty(m: IncomingMessage): Partial<IncomingMessage> {
  return Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined && v !== '')) as Partial<IncomingMessage>;
}
