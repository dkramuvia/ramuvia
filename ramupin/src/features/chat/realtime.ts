import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { io, type Socket } from 'socket.io-client';

import { toChatMessage } from '@/api/endpoints/chat';
import { queryClient } from '@/api/queryClient';
import { env, isLive } from '@/config/env';
import { endSession, refreshAccessToken } from '@/features/auth/session';
import { chatKeys } from '@/features/chat/queries';
import { messageStore } from '@/db/messages';
import { setWatchMode } from '@/features/location/watchMode';
import { engineLive } from '@/features/location/engine';
import { setViewers } from '@/features/location/viewers';
import { friendKeys } from '@/features/friends/queries';
import { groupKeys } from '@/features/groups/queries';
import { saveCardToInbox, useAlertStore } from '@/features/alerts/alertStore';
import { geofenceMessage } from '@/features/alerts/incomingMessages';
import { useMessageStore } from '@/features/alerts/messageStore';
import i18n from '@/i18n';
import { useAuthStore } from '@/stores/authStore';
import type { ChatMessage } from '@/types/models';

/**
 * 실시간 연결 (WBS 7.5).
 * 로그인 상태면 서버에 붙어서 새 메시지를 바로 받습니다. 앱이 꺼져 있을 때는 푸시 알림(다음 단계).
 *
 * 12-15 대표 결정 (2차 측정 보고서 답변 4번): 앱을 안 볼 때는 연결을 끊습니다.
 * 백그라운드에서 5분마다 연결 유지 신호가 오가며 폰을 깨웠기 때문입니다. 그동안 채팅·알림·친구 위치 확인은 푸시로 받고,
 * 앱을 다시 열면 바로 다시 붙어서 놓친 것을 한 번에 받아 옵니다.
 */
let socket: Socket | null = null;
/** 지금 보고 있는 친구들. 다시 연결되면 서버에 다시 알립니다 (끊긴 동안 서버가 잊음) */
let watchedIds: string[] = [];
/** 연결되기 전에 지도 새로고침을 부탁받았으면 연결되자마자 보냅니다 */
let pendingRefreshIds: string[] = [];
let refreshTimers: ReturnType<typeof setTimeout>[] = [];
/** 지금 연결에 쓴 토큰. 토큰이 바뀌면 다시 붙습니다 */
let socketToken: string | null = null;
/** 백그라운드로 간 뒤 이만큼 지나면 끊습니다. 잠깐 다른 앱을 보고 오는 정도는 그대로 둡니다 */
const BACKGROUND_CLOSE_MS = 30_000;

interface ServerSos {
  sosId?: string;
  nickname: string;
  latitude: number | null;
  longitude: number | null;
  /** 고도(m). 예전 서버는 안 보냅니다 */
  altitude?: number | null;
  /** 보낸 사람 휴대폰 번호 ([전화걸기]용). 예전 서버는 안 보냅니다 */
  phone?: string | null;
  placeName: string | null;
  placeAddress: string | null;
  startedAt: string;
  /** 서버가 받은 시각 = 보낸 사람 화면·SOS 기록의 보낸 시각 (대표 리포트 4차). 예전 서버는 안 보냅니다 */
  createdAt?: string;
  status?: 'sent' | 'cancelled' | 'resolved';
  /** 취소·종료 시각 (대표 리포트 4차, 예전 서버는 안 보냅니다) */
  endedAt?: string;
  hasAudio?: boolean;
  /** 이미 보낸 SOS 에 녹음이 붙었다는 알림 */
  audioAdded?: boolean;
}

interface ServerMessage {
  id: string;
  roomId: string;
  senderId: string | null;
  type: ChatMessage['type'];
  text?: string;
  place?: ChatMessage['place'];
  photo?: ChatMessage['photo'];
  createdAt: string;
}

function addMessage(message: ChatMessage) {
  // 받은 즉시 기기에도 저장 (WBS 7.6: 방이 삭제돼도 내 폰에는 남음)
  try {
    messageStore.save([message]);
  } catch (error) {
    console.warn('[chat] 기기 저장 실패', String(error));
  }
  queryClient.setQueryData<ChatMessage[]>(chatKeys.messages(message.roomId), (list = []) =>
    list.some((m) => m.id === message.id) ? list : [...list, message],
  );
  queryClient.invalidateQueries({ queryKey: chatKeys.rooms, exact: true });
}

function connect(token: string) {
  socket?.close();
  socketToken = token;
  socket = io(env.wsUrl, { path: '/ws', transports: ['websocket'], auth: { token }, reconnectionDelayMax: 10_000 });

  socket.on('connect_error', (error) => __DEV__ && console.log('[realtime] 연결 오류', String(error)));
  // 다시 붙을 때마다 보고 있던 친구를 다시 알립니다 (백그라운드에서 끊었다 다시 붙거나, 네트워크가 끊겼다 붙은 경우)
  socket.on('connect', () => {
    if (watchedIds.length > 0) socket?.emit('watch', { userIds: watchedIds });
    if (pendingRefreshIds.length > 0) sendRefresh(pendingRefreshIds);
  });
  socket.on('message', (payload: ServerMessage) => addMessage(toChatMessage(payload)));
  // 상대가 방을 읽으면 내 메시지의 "읽음" 을 바로 바꿉니다 (보완 4.18)
  socket.on('read', ({ roomId }: { roomId: string }) => {
    queryClient.invalidateQueries({ queryKey: chatKeys.readState(roomId) });
  });
  // 누가 내 지도를 보기 시작/그만두면 서버가 알려 줍니다 (GPS 보고서 2-1 6번)
  socket.on('watch-mode', ({ on, viewers }: { on: boolean; viewers?: string[] }) => {
    void setWatchMode(on);
    // 누가 보고 있는지 지도에 띄웁니다 (설계서 20장 Q4, 12-10 대표 결정)
    setViewers(on ? (viewers ?? []) : []);
    // 네이티브 엔진: 앱이 켜져 있으면 푸시보다 소켓이 먼저 닿습니다 → 바로 LIVE (설계서 10장).
    // 끝내는 것은 엔진이 위치 응답(watched)으로 판단하므로 여기서는 켜기만 합니다
    if (on) engineLive(true);
  });

  // 내가 보고 있는 친구의 위치가 갱신될 때마다 바로 받습니다.
  // 30초 주기 재조회(FRIENDS_REFETCH_MS)는 소켓이 끊겼을 때를 위한 대비로 남겨 둡니다
  socket.on('friend-location', () => {
    queryClient.invalidateQueries({ queryKey: friendKeys.list, exact: true });
  });

  // 친구가 SOS 를 눌렀을 때 (WBS 7.9). 누구에게 보낼지는 서버가 정합니다
  socket.on('sos', (payload: ServerSos) => {
    queryClient.invalidateQueries({ queryKey: ['sos', 'received'] });
    if (payload.status === 'cancelled' || payload.status === 'resolved') {
      // 대표 리포트 4차: 상황 종료 뒤 받는 쪽 화면에는 아무것도 안 떠서 기록 상태만 바뀌었습니다.
      // 열려 있던 긴급 팝업을 "안전하다고 알렸어요 / 취소했어요" 로 바꿔 띄웁니다 (전화 버튼 없음).
      // 예전 서버는 이름 없이 sosId·status 만 보내므로, 그때는 열려 있던 팝업만 바꿉니다
      const store = useAlertStore.getState();
      const open = store.popup?.kind === 'sos' && store.popup.sosId === payload.sosId ? store.popup : null;
      if (!payload.nickname && !open) return;
      store.showPopup({
        kind: 'sos',
        sosId: payload.sosId,
        name: payload.nickname || open?.name || '',
        place: open?.place ?? {
          placeName: payload.placeName ?? undefined,
          address: payload.placeAddress ?? '',
          latitude: payload.latitude ?? 0,
          longitude: payload.longitude ?? 0,
        },
        sentAt: open?.sentAt ?? payload.createdAt ?? payload.startedAt,
        hasVoice: false,
        status: payload.status,
        endedAt: payload.endedAt ?? new Date().toISOString(),
      });
      return;
    }
    // 위치를 먼저 보내고 녹음은 뒤에 붙습니다 (대표 리포트 88). 같은 SOS 팝업이 떠 있으면 듣기 버튼만 켭니다
    if (payload.audioAdded) {
      const store = useAlertStore.getState();
      const open = store.popup;
      if (open?.kind === 'sos' && open.sosId === payload.sosId) useAlertStore.setState({ popup: { ...open, hasVoice: true } });
      return;
    }
    useAlertStore.getState().showPopup({
      kind: 'sos',
      sosId: payload.sosId,
      name: payload.nickname,
      place: {
        placeName: payload.placeName ?? undefined,
        address: payload.placeAddress ?? '',
        latitude: payload.latitude ?? 0,
        longitude: payload.longitude ?? 0,
      },
      sentAt: payload.createdAt ?? payload.startedAt,
      hasVoice: payload.hasAudio ?? false,
      altitude: payload.altitude ?? undefined,
      phone: payload.phone ?? undefined,
    });
  });

  // 친구가 안심장소를 드나들면 (WBS 9.4). 받을 사람은 서버가 정합니다
  // 12-11 대표 에러리포트: 잠깐 떴다 사라지는 카드 대신 "메시지가 왔어요" 배너 → 내용 창 (예약 메시지와 같은 창)
  socket.on(
    'geofence',
    ({ nickname, zoneId, zoneName, kind, occurredAt }: { nickname: string; zoneId: string; zoneName: string; kind: 'enter' | 'leave'; occurredAt?: string }) => {
      const card = { kind: kind === 'enter' ? ('arrive' as const) : ('leave' as const), name: nickname, place: zoneName };
      saveCardToInbox(`card-${Date.now()}`, card);
      queryClient.invalidateQueries({ queryKey: ['history'] });
      const text = i18n.t(kind === 'enter' ? 'alerts.arriveTitle' : 'alerts.leaveTitle', { name: nickname, place: zoneName });
      useMessageStore.getState().receive(geofenceMessage({ zoneId, kind, nickname, occurredAt: occurredAt ?? new Date().toISOString(), text }), 'banner');
    },
  );

  /**
   * 과속 경고 (WBS 8.1). 두 가지가 같은 통로로 옵니다.
   *   - `speeding`       : **내가** 과속 중 → 운전 중이라 즉시 팝업
   *   - `speedingFriend` : **친구가** 과속 중 → 놀라지 않게 카드로만
   */
  socket.on('speeding', (payload: { kind: 'speeding' | 'speedingFriend'; speedKmh: number; nickname?: string }) => {
    if (payload.kind === 'speedingFriend') {
      useAlertStore.getState().pushCard({ kind: 'speeding', name: payload.nickname ?? '', speedKmh: Math.round(payload.speedKmh) });
      return;
    }
    useAlertStore.getState().showPopup({ kind: 'speeding', speedKmh: Math.round(payload.speedKmh) });
  });

  /**
   * 위험지역에 들어갔을 때 (WBS 9.6).
   * 지금 그곳에 있는 본인에게 오는 알림이라 바로 팝업으로 띄웁니다.
   */
  socket.on('danger-zone', (payload: { zoneName: string; place: { latitude: number; longitude: number } }) => {
    useAlertStore.getState().showPopup({
      kind: 'dangerZone',
      zoneName: payload.zoneName,
      place: { latitude: payload.place.latitude, longitude: payload.place.longitude, address: '' },
    });
  });

  // 친구 요청·수락이 오면 바로 목록을 다시 받습니다 (30초 새로고침을 기다리면 "20초 뒤에 친구가 생김", 대표 리포트 70)
  socket.on('friends-changed', () => {
    queryClient.invalidateQueries({ queryKey: friendKeys.list });
  });

  socket.on('rooms-changed', () => {
    queryClient.invalidateQueries({ queryKey: chatKeys.rooms, exact: true });
    queryClient.invalidateQueries({ queryKey: groupKeys.list, exact: true });
  });

  socket.on('auth-error', async ({ code }: { code: string }) => {
    if (code === 'TOKEN_INVALID') {
      // access token 이 만료된 경우: 갱신 후 다시 연결
      const fresh = await refreshAccessToken();
      if (fresh) connect(fresh);
      return;
    }
    if (code === 'SESSION_REPLACED') await endSession('replaced');
    else if (code === 'SESSION_REVOKED') await endSession('revoked');
  });
}

/**
 * "지금 이 친구들 지도를 보고 있다"를 서버에 알립니다 (GPS 보고서 2-1 6번).
 * 서버가 그 친구들 폰에만 촘촘한 수집을 켜라고 알리고, 화면을 닫으면 되돌립니다.
 */
export function watchFriends(userIds: string[]) {
  watchedIds = userIds;
  if (socket?.connected) socket.emit('watch', { userIds });
}

/**
 * 지도를 열 때 친구 전체 위치를 한 번 새로 받습니다 (12-24 대표 결정 '자동 1회 갱신 = 전체 내 친구').
 * 머무는 친구 폰은 위치를 보내지 않으므로 서버가 한 번 깨우고, 답이 올 때쯤 목록을 몇 번 다시 받습니다
 * (고른 친구가 아니면 위치가 와도 소켓 알림이 오지 않습니다)
 */
export function refreshFriends(userIds: string[]) {
  if (userIds.length === 0) return;
  if (socket?.connected) sendRefresh(userIds);
  else pendingRefreshIds = userIds;
}

/** 푸시 → 폰이 깨어나 위치를 보내기까지 보통 2~5초, 늦으면 수십 초 */
const REFRESH_REFETCH_MS = [4_000, 10_000, 20_000, 40_000];

function sendRefresh(userIds: string[]) {
  pendingRefreshIds = [];
  socket?.emit('refresh-friends', { userIds });
  refreshTimers.forEach(clearTimeout);
  refreshTimers = REFRESH_REFETCH_MS.map((ms) => setTimeout(() => void queryClient.invalidateQueries({ queryKey: friendKeys.list, exact: true }), ms));
}

export function unwatchFriends() {
  watchedIds = [];
  socket?.emit('unwatch');
}

export function disconnectRealtime() {
  pendingRefreshIds = [];
  refreshTimers.forEach(clearTimeout);
  refreshTimers = [];
  socket?.close();
  socket = null;
  socketToken = null;
}

/** 백그라운드에서 끊긴 동안 놓친 것을 받아 옵니다 (채팅방·메시지·친구·기록·알림 등 화면에 걸린 것 전부) */
function catchUp() {
  void queryClient.invalidateQueries();
}

/** 루트 레이아웃에서 한 번 호출 */
export function useRealtime() {
  const accessToken = useAuthStore((s) => s.accessToken);
  const enabled = isLive('chat') && !!accessToken && accessToken !== 'dev-token';
  // 'inactive'(알림창을 내림 등)는 앞에 있는 것으로 봅니다. 홈으로 나가면 'background'
  const [background, setBackground] = useState(() => AppState.currentState === 'background');

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setBackground(state === 'background'));
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!enabled || !accessToken) {
      disconnectRealtime();
      return;
    }
    if (background) {
      // 앱을 안 보면 잠시 뒤 끊습니다 (12-15 대표 결정)
      const timer = setTimeout(disconnectRealtime, BACKGROUND_CLOSE_MS);
      return () => clearTimeout(timer);
    }
    // 앞으로 왔음: 끊겨 있었으면 바로 다시 붙고, 그동안 놓친 것을 받아 옵니다.
    // 토큰만 바뀌었으면(갱신·다른 계정) 새 토큰으로 다시 붙습니다
    if (!socket) {
      connect(accessToken);
      catchUp();
    } else if (socketToken !== accessToken) {
      connect(accessToken);
    }
  }, [enabled, accessToken, background]);

  useEffect(() => () => disconnectRealtime(), []);
}
