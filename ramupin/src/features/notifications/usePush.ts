import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { inbox } from '@/db/inbox';
import { handleDataOnlyPush, isDataOnlyPush, speakTitleBody } from './dataOnlyPush';
import { handleEnginePush } from '@/features/location/engine';
import { receivePush } from '@/features/alerts/incomingMessages';
import { registerForPush } from './push';
import { selectIsSignedIn, useAuthStore } from '@/stores/authStore';
import { queryClient } from '@/api/queryClient';
import { friendKeys } from '@/features/friends/queries';
import { usePreferencesStore } from '@/stores/preferencesStore';
import type { HistoryCategory, HistoryEventType } from '@/types/models';

/**
 * 푸시 알림 연결 (WBS 6단계, 9.7).
 *
 * 하는 일 네 가지
 *   1. 로그인하면 이 기기의 푸시 토큰을 서버에 등록
 *   2. 알림을 받으면 기기 보관함에 저장 (앱을 지우기 전까지 남음)
 *   3. 알림을 누르면 해당 화면으로 이동
 *   4. 소리로 읽어 달라는 예약 메시지는 읽어 줌. 안드로이드는 앱이 꺼져 있어도 데이터 푸시로 깨어나 읽습니다 (dataOnlyPush.ts)
 */
export function usePush() {
  const isSignedIn = useAuthStore(selectIsSignedIn);
  const { i18n } = useTranslation();

  // 1) 토큰 등록. 로그인 상태가 되면 한 번, 앱 언어를 바꾸면 다시 (서버가 푸시를 그 언어로 보냅니다)
  useEffect(() => {
    if (!isSignedIn) return;
    void registerForPush();
  }, [isSignedIn, i18n.language]);

  // 2) 받은 알림을 보관함에 저장
  useEffect(() => {
    const received = Notifications.addNotificationReceivedListener((notification) => {
      // 위치 엔진 신호(LIVE 요청)는 알림이 아닙니다
      if (handleEnginePush(notification.request.content.data)) return;
      // 데이터만 온 푸시는 알림을 앱이 직접 띄웁니다. 띄운 알림이 다시 여기로 와서 보관함에 남습니다
      if (isDataOnlyPush(notification.request.content.data)) {
        void handleDataOnlyPush(notification.request.content.data);
        return;
      }
      saveToInbox(notification.request.content);
      speakIfAsked(notification.request);
      // 예약 메시지·안심존 알림은 위쪽에 "메시지가 왔어요" 배너 (12-11 대표 에러리포트: 소리만 나고 내용을 볼 수 없음)
      receivePush(notification, 'banner');
    });
    return () => received.remove();
  }, []);

  // 3) 알림을 누르면 해당 화면으로
  useEffect(() => {
    const tapped = Notifications.addNotificationResponseReceivedListener(openResponse);
    // 앱이 완전히 꺼져 있을 때 알림을 눌러 켜면 위 리스너가 놓칠 수 있습니다.
    // 그 알림이 보관함에도 안 남고 화면도 안 열렸습니다 (12-04 A32 리포트 E-03). 켜질 때 한 번 확인합니다
    void Notifications.getLastNotificationResponseAsync()
      .then((last) => {
        if (last) openResponse(last);
      })
      .catch(() => undefined);
    return () => tapped.remove();
  }, []);
}

/** 이미 처리한 알림 누름. 켜질 때 확인한 것과 리스너가 같은 걸 두 번 열지 않게 */
const opened = new Set<string>();

function openResponse(response: Notifications.NotificationResponse) {
  const request = response.notification.request;
  if (opened.has(request.identifier)) return;
  opened.add(request.identifier);
  const content = request.content;
  saveToInbox(content);
  speakIfAsked(request);
  // 예약 메시지·안심존 알림은 히스토리로 보내지 않고 그 자리에서 내용 창을 엽니다 (12-11 대표 에러리포트)
  if (receivePush(response.notification, 'open')) return;
  const route = (content.data as { route?: string } | undefined)?.route;
  // 서버가 보내 준 화면 주소. 없으면 알림 보관함(히스토리)으로
  if (typeof route === 'string' && route.startsWith('/')) router.push(route as never);
  else router.push('/settings/history');
}

/** 이미 읽어 준 알림. 켜져 있을 때 받고 다시 눌러도 두 번 읽지 않습니다 */
const spoken = new Set<string>();

/**
 * 소리로 읽어 줍니다.
 *   - 예약 메시지에 "소리로 읽기"가 켜져 있으면 (서버 scheduled-sender 의 data.tts)
 *   - 채팅 메시지는 알림 설정의 "받은 메시지 소리로 읽기"를 켰으면 (대표 리포트 2차 113). 제목이 보낸 사람·방 이름입니다
 */
function speakIfAsked(request: Notifications.NotificationRequest) {
  const { title, body, data } = request.content;
  const d = (data ?? {}) as { kind?: string; tts?: string };
  const asked =
    (d.kind === 'scheduledMessage' && d.tts === '1') || (d.kind === 'chat' && usePreferencesStore.getState().readMessagesAloud);
  if (!asked || spoken.has(request.identifier)) return;
  spoken.add(request.identifier);
  speakTitleBody(title, body);
}

type PushData = { kind?: string; track?: string; route?: string; id?: string; sosId?: string; status?: string };

const ANOMALY_TYPES: Record<string, HistoryEventType> = { battery: 'batteryLow', no_signal: 'gpsLost', no_signal_still: 'gpsLost' };

/**
 * 푸시 종류로 히스토리 칸을 정합니다. 예전에는 모든 푸시를 '긴급/안전'으로 넣어
 * 채팅·친구 요청·예약 메시지까지 섞였습니다 (대표 리포트 55·75).
 * 채팅은 대화방에 남으므로 보관하지 않습니다.
 */
function classify(data: PushData): { type: HistoryEventType; category: HistoryCategory } | null {
  if (data.kind === 'chat') return null;
  if (data.sosId) return { type: 'sos', category: 'safety' };
  if (data.track) return { type: ANOMALY_TYPES[data.track] ?? 'noMovement', category: 'safety' };
  if (data.kind === 'speeding' || data.kind === 'speedingFriend') return { type: 'speeding', category: 'safety' };
  if (data.kind === 'dangerZone') return { type: 'dangerZone', category: 'safety' };
  if (data.kind === 'enter') return { type: 'geofenceArrive', category: 'safety' };
  if (data.kind === 'leave') return { type: 'geofenceLeave', category: 'safety' };
  if (data.kind === 'friendRequest') return { type: 'friendRequest', category: 'place' };
  return { type: 'notice', category: 'place' };
}

/** 같은 알림을 두 번 받아도(수신 + 누름) 한 번만 남습니다 (id 기준) */
function saveToInbox(content: Notifications.NotificationContent) {
  const data = (content.data ?? {}) as PushData;
  if (data.kind === 'friendRequest') queryClient.invalidateQueries({ queryKey: friendKeys.list });
  const kind = classify(data);
  if (!kind) return;
  // 제목이 앱 이름이 아니면(예약 메시지 제목·SOS 보낸 사람 등) 누가/무엇인지 보이게 함께 남깁니다
  const title = content.title && content.title !== '라무핀' && content.title !== 'RamuPin' ? content.title : '';
  const body = content.body ?? '';
  const message = title && !body.includes(title) ? `${title} · ${body}` : body || title;
  try {
    inbox.add({
      id: data.id ?? `push-${content.title ?? ''}-${content.body ?? ''}`,
      type: kind.type,
      category: kind.category,
      message,
      createdAt: new Date().toISOString(),
      // 히스토리에서 눌렀을 때 제목·내용을 따로 보여 주려고 함께 남깁니다 (받은 예약 메시지, 대표 리포트 12-07)
      payload: { ...data, title: content.title ?? undefined, body: content.body ?? undefined },
    });
    queryClient.invalidateQueries({ queryKey: ['history'] });
  } catch (error) {
    console.warn('[push] 보관함 저장 실패', String(error));
  }
}

