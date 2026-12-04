import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import i18n from '@/i18n';
import { formatDuration } from '@/features/journey/routeLayers';

/**
 * 끝내지 않은 SOS 를 "아직 진행 중"으로 볼 기간.
 * 서버는 종료하지 않은 SOS 를 '도움 요청 중'으로 계속 남겨 둡니다 (자동 종료 없음).
 * 하루가 지난 것은 지도 배너에서 빼고, 받은 쪽 팝업도 '종료된 SOS' 로 보여 줍니다
 * (12-04 이동수신 보고서 문제 1: 11/26 SOS 를 12/1 에 열었더니 구조대 전화 버튼이 켜져 있었음)
 */
const SOS_ACTIVE_WINDOW_MS = 24 * 60 * 60_000;

/** 보낸 지 하루가 지난 SOS (상태가 '도움 요청 중' 이어도 지난 기록으로 봅니다) */
function isSosExpired(createdAt: string, now: number): boolean {
  const at = new Date(createdAt).getTime();
  return !Number.isNaN(at) && now - at >= SOS_ACTIVE_WINDOW_MS;
}

export type SosStatus = 'sent' | 'resolved' | 'cancelled';
export type SosPhase = 'live' | 'resolved' | 'cancelled' | 'expired';

/**
 * SOS 의 지금 단계. 종료·취소가 아니면 '도움 요청 중' 인데, 하루가 지났으면 지난 기록(expired)입니다.
 * 상태를 모르면(예전 알림) '도움 요청 중' 으로 봅니다
 */
export function sosPhase(status: SosStatus | undefined, createdAt: string, now = Date.now()): SosPhase {
  if (status === 'resolved' || status === 'cancelled') return status;
  return isSosExpired(createdAt, now) ? 'expired' : 'live';
}

/** 지금 도움이 필요한 SOS 인지 */
export function isSosLive(status: SosStatus | undefined, createdAt: string, now = Date.now()): boolean {
  return sosPhase(status, createdAt, now) === 'live';
}

/**
 * 지난 시간. 하루가 넘으면 날짜로 ("5일").
 * 예전에는 시·분만 계산해 며칠 지난 SOS 도 "120시간 1분" 처럼 나왔습니다 (12-04 이동수신 보고서 문제 1)
 */
export function formatElapsed(minutes: number, options: { coarse?: boolean } = {}): string {
  const m = Math.max(0, Math.floor(minutes));
  if (m >= 24 * 60) return i18n.t('sos.elapsedDays', { count: Math.floor(m / (24 * 60)) });
  // 배너처럼 좁은 곳은 시간 단위까지만 ("5시간")
  if (options.coarse && m >= 60) return i18n.t('map.durationHours', { hours: Math.floor(m / 60) });
  return formatDuration(m);
}

/**
 * 지금 시각. intervalMs 마다, 그리고 앱으로 돌아올 때 바뀝니다.
 * 대표 리포트 4차: 열어 둔 채로 2분이 지나도 그대로였습니다.
 * 12-04 이동수신 보고서 문제 1: 뒤에 있는 동안 타이머가 멈춰 '현재 시각' 이 6분 늦게 보였습니다 → 돌아오면 바로 새로
 */
export function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') setNow(new Date());
    });
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, [intervalMs]);
  return now;
}
