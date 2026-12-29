import * as Notifications from 'expo-notifications';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { useMessageStore, type IncomingMessage, type ReceiveMode } from './messageStore';
import { apiClient } from '@/api/client';
import { isLive } from '@/config/env';
import { selectIsSignedIn, useAuthStore } from '@/stores/authStore';
import type { HistoryEvent } from '@/types/models';

/**
 * 받은 메시지 창(messageStore)에 넣을 것을 모읍니다. 세 군데서 옵니다
 *   1. 푸시: 앱이 켜져 있을 때 받음, 알림을 누름 (usePush 가 부릅니다)
 *   2. 알림 창에 남아 있는 것: 앱이 꺼져 있을 때 온 것
 *   3. 서버의 "받은 예약 메시지" 내역: 알림을 지웠거나 알림이 늦게 와도 놓치지 않게
 */

type PushData = {
  kind?: string;
  id?: string;
  title?: string;
  senderName?: string;
  sentAt?: string;
  tts?: string;
  zoneId?: string;
  nickname?: string;
  occurredAt?: string;
};

/** 푸시 한 건 → 받은 메시지. 예약 메시지·안심존 드나듦이 아니면 null */
export function messageFromPush(content: Notifications.NotificationContent, notificationId?: string, receivedAt?: number): IncomingMessage | null {
  const data = (content.data ?? {}) as PushData;
  const at = (iso: string | undefined) => iso ?? new Date(receivedAt ?? Date.now()).toISOString();
  if (data.kind === 'scheduledMessage') {
    return {
      id: data.id ?? `scheduled-push-${content.title ?? ''}-${content.body ?? ''}`,
      kind: 'scheduled',
      title: content.title && content.title !== '라무핀' && content.title !== 'RamuPin' ? content.title : '',
      body: content.body ?? '',
      senderName: data.senderName || undefined,
      at: at(data.sentAt),
      tts: data.tts === '1',
      notificationId,
    };
  }
  if (data.zoneId && (data.kind === 'enter' || data.kind === 'leave')) {
    return geofenceMessage({ zoneId: data.zoneId, kind: data.kind, nickname: data.nickname, occurredAt: at(data.occurredAt), text: content.body ?? '', notificationId });
  }
  return null;
}

/** 안심존 드나듦. 소켓과 푸시가 같은 것을 두 번 줄 수 있어 시각까지 넣은 id 로 하나로 합칩니다 */
export function geofenceMessage(e: { zoneId: string; kind: 'enter' | 'leave'; nickname?: string; occurredAt: string; text: string; notificationId?: string }): IncomingMessage {
  return {
    id: `geo-${e.zoneId}-${e.kind}-${e.occurredAt}`,
    kind: 'geofence',
    title: '',
    body: e.text,
    senderName: e.nickname || undefined,
    at: e.occurredAt,
    notificationId: e.notificationId,
  };
}

export function receivePush(notification: Notifications.Notification, mode: ReceiveMode) {
  const message = messageFromPush(notification.request.content, notification.request.identifier, notification.date);
  if (message) useMessageStore.getState().receive(message, mode);
  return !!message;
}

/** 알림 창에 남은 예약 메시지·안심존 알림 */
async function collectPresented() {
  const presented = await Notifications.getPresentedNotificationsAsync().catch(() => [] as Notifications.Notification[]);
  for (const n of presented) receivePush(n, 'quiet');
}

/** 서버 내역에서 지난번 이후 받은 예약 메시지 */
async function fetchReceivedScheduled() {
  if (!isLive('me')) return;
  const store = useMessageStore.getState();
  // 처음에는 지금부터. 예전에 받은 것까지 한꺼번에 뜨면 안 됩니다 (그건 히스토리에 있습니다)
  if (!store.fetchedUntil) {
    store.setFetchedUntil(new Date().toISOString());
    return;
  }
  const since = store.fetchedUntil;
  const { data } = await apiClient.get<HistoryEvent[]>('/me/history', { params: { category: 'place' } });
  const fresh = data.filter((e) => e.id.startsWith('scheduled-') && e.createdAt > since);
  for (const e of fresh) {
    store.receive(
      {
        id: e.id,
        kind: 'scheduled',
        title: e.detail?.title ?? '',
        body: e.detail?.body ?? e.message,
        senderName: e.detail?.nickname || undefined,
        at: e.createdAt,
      },
      'quiet',
    );
  }
  const newest = fresh.reduce((max, e) => (e.createdAt > max ? e.createdAt : max), since);
  store.setFetchedUntil(newest);
}

/** 앱이 켜질 때·앞으로 올 때 놓친 것을 모읍니다. 로그인한 뒤에만 */
export function useIncomingMessages() {
  const isSignedIn = useAuthStore(selectIsSignedIn);
  useEffect(() => {
    if (!isSignedIn) return;
    const collect = () => {
      void collectPresented();
      void fetchReceivedScheduled().catch((error: unknown) => console.warn('[message] 받은 예약 메시지 확인 실패', String(error)));
    };
    collect();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') collect();
    });
    return () => sub.remove();
  }, [isSignedIn]);

  // 12-15 대표 피그마 (13191:6150): 앱 아이콘 숫자(10)와 메시지 창(2개)이 달랐습니다.
  // 아이콘 숫자를 읽지 않은 메시지 수에 맞춥니다 (숫자를 따로 받는 런처만. 알림 수로 세는 런처는 위 receive 의 지우기로 맞춤)
  const unreadCount = useMessageStore((s) => s.unread.length);
  useEffect(() => {
    if (!isSignedIn) return;
    void Notifications.setBadgeCountAsync(unreadCount).catch(() => undefined);
  }, [isSignedIn, unreadCount]);
}
