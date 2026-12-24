import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { refreshFriends, unwatchFriends, watchFriends } from '@/features/chat/realtime';

/**
 * "지금 이 친구들 지도를 보고 있다"를 서버에 알립니다 (GPS 보고서 2-1 6번, 4-3).
 *
 * 서버는 이 신호를 받은 친구들 폰에만 촘촘한 수집(5초)을 켜라고 알리고,
 * 화면을 닫거나 앱을 내리면 바로 되돌립니다. 아무도 안 볼 때 촘촘히 보내면
 * 배터리와 서버 비용을 그냥 버리는 셈이기 때문입니다.
 */
export function useWatchFriends(friendIds: string[]) {
  // 배열은 매번 새로 만들어지므로 내용으로 비교합니다 (같은 목록에 계속 다시 보내지 않게)
  const key = friendIds.join(',');

  useEffect(() => {
    if (!key) return;
    const ids = key.split(',');
    watchFriends(ids);

    // 앱을 내리면 지도를 보고 있는 게 아니므로 꺼 줍니다
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') watchFriends(ids);
      else unwatchFriends();
    });

    return () => {
      sub.remove();
      unwatchFriends();
    };
  }, [key]);
}

/**
 * 지도를 열 때(탭에 들어올 때·앱으로 돌아올 때) 친구 전체 위치를 한 번 새로 받습니다
 * (12-24 대표 결정 '자동 1회 갱신 = 전체 내 친구'. 그래야 머물던 친구도 지금 자리로 초기화됩니다).
 * 친구 목록이 늦게 오면 목록이 온 뒤에 보냅니다. 너무 자주 깨우지 않게 서버가 다시 거릅니다 (30초·1분·시간당 20회)
 */
export function useRefreshFriendsOnOpen(focused: boolean, friendIds: string[]) {
  const key = friendIds.join(',');
  const idsRef = useRef<string[]>([]);
  // 열었는데 친구 목록이 아직 없어서 못 보냄 → 목록이 오면 보냅니다
  const waitingRef = useRef(false);

  // 아래 효과보다 먼저 둡니다 (열 때 최신 목록을 쓰게)
  useEffect(() => {
    idsRef.current = key ? key.split(',') : [];
    if (focused && waitingRef.current && idsRef.current.length > 0) {
      waitingRef.current = false;
      refreshFriends(idsRef.current);
    }
  }, [key, focused]);

  useEffect(() => {
    if (!focused) return;
    const open = () => {
      if (idsRef.current.length > 0) refreshFriends(idsRef.current);
      else waitingRef.current = true;
    };
    open();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') open();
    });
    return () => {
      sub.remove();
      waitingRef.current = false;
    };
  }, [focused]);
}
