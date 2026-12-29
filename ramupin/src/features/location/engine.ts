import Constants from 'expo-constants';
import Storage from 'expo-sqlite/kv-store';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

import { locationsApi } from '@/api/endpoints/locations';
import { env } from '@/config/env';
import i18n from '@/i18n';
import { useAuthStore } from '@/stores/authStore';
import { locationEngine, type EngineStatus } from '../../../modules/ramupin-gps';

/**
 * 네이티브 위치 엔진 연결 (라무핀 위치수집 최적화 설계서 v1.0, 2026-12-09).
 *
 * 안드로이드 새 빌드에서는 위치 수집·판정·전송을 모두 네이티브 엔진(modules/ramupin-gps/engine)이 합니다.
 * 앱(JS)은 설계서 3.1 대로 '설정값 전달과 화면 표시만' 합니다:
 *   - 로그인하면 위치 올리기 전용 토큰을 받아 엔진에 넘김 (엔진은 앱 화면 없이도 혼자 보냄)
 *   - 공유 켜기·끄기, 숨김 모드, SOS·친구가 볼 때(LIVE) 알리기
 * 아이폰·옛 빌드는 엔진이 없어 예전 expo-location 수집(backgroundTask.ts)을 그대로 씁니다.
 */

export const engine = Platform.OS === 'android' ? locationEngine : null;

/** 이 기기가 네이티브 엔진을 쓰는지 */
export const usesEngine = () => engine !== null;

const TOKEN_AT_KEY = 'engine-token-at';
/** 엔진 토큰은 30일. 7일마다 새로 받습니다 */
const TOKEN_REFRESH_MS = 7 * 24 * 60 * 60_000;

function hasRealToken() {
  const token = useAuthStore.getState().accessToken;
  return !!token && token !== 'dev-token';
}

/** 지금 로그인한 사용자 ID (access token 의 sub, 없으면 저장된 사용자) */
function currentUserId(): string | undefined {
  const { accessToken, user } = useAuthStore.getState();
  try {
    const part = accessToken?.split('.')[1];
    if (part) {
      const sub = (JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: string }).sub;
      if (sub) return sub;
    }
  } catch {
    // 토큰을 못 읽으면 저장된 사용자
  }
  return user?.id;
}

let syncing: Promise<boolean> | null = null;

/**
 * 엔진에 서버 주소·토큰·원격 설정을 넘깁니다. 로그인 상태에서만.
 * 토큰이 없거나 서버가 거절했거나 오래됐으면 새로 받습니다. 넘겼으면 true
 */
export function syncEngine(force = false): Promise<boolean> {
  if (!engine || !hasRealToken()) return Promise.resolve(false);
  syncing ??= (async () => {
    try {
      // 먼저 계정을 알려 줍니다. 다른 계정의 토큰이면 엔진이 버리고(hasToken=false) 아래에서 새로 받습니다
      const accountId = currentUserId();
      if (accountId) engine.engineConfigure({ accountId });
      const status = engine.engineStatus();
      const at = Number((await Storage.getItem(TOKEN_AT_KEY)) ?? 0);
      const due = force || !status.hasToken || status.tokenRejected || Date.now() - at > TOKEN_REFRESH_MS;
      const base = {
        apiBase: env.apiBaseUrl,
        appVersion: `${Constants.expoConfig?.version ?? ''} (${Constants.expoConfig?.android?.versionCode ?? ''})`,
        notificationTitle: i18n.t('locationService.title'),
        notificationBody: i18n.t('locationService.body'),
        notificationLiveBody: i18n.t('locationService.liveBody'),
      };
      if (!due) {
        engine.engineConfigure(base);
        return true;
      }
      const issued = await locationsApi.engineToken();
      engine.engineConfigure({ ...base, token: issued.token, params: issued.params });
      await Storage.setItem(TOKEN_AT_KEY, String(Date.now()));
      return true;
    } catch (error) {
      console.warn('[engine] 토큰 받기 실패', String(error));
      return false;
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

/** 공유 켜기. 화면이 앞에 있을 때 불러야 합니다 (안드로이드 12+ 포그라운드 서비스 제한) */
export async function startEngine(): Promise<boolean> {
  if (!engine) return false;
  await syncEngine();
  return engine.engineStart();
}

/** 공유 끄기. sendOff = 친구에게 '위치 공유 꺼짐' 을 알림 (로그아웃이면 false, 설계서 4.6) */
export function stopEngine(sendOff: boolean) {
  if (!engine) return;
  engine.engineStop(sendOff);
  if (!sendOff) void Storage.removeItem(TOKEN_AT_KEY);
}

export function engineStatus(): EngineStatus | null {
  try {
    return engine?.engineStatus() ?? null;
  } catch {
    return null;
  }
}

/** 엔진이 켜져서 위치를 맡고 있는지 (화면 쪽 업로드는 쉼) */
export function engineIsCollecting(): boolean {
  const status = engineStatus();
  return !!status?.enabled && !status.paused;
}

/**
 * 앱을 열 때 내 위치가 맞는지 한 번 다시 잽니다 (12-29: 실내에서 튄 자리에 5시간 굳은 대표 폰).
 * 엔진이 머무는 중일 때만 동작하고, 2분 안에 다시 부르면 건너뜁니다
 */
export function engineRecheck() {
  if (!engine?.engineRecheck) return;
  try {
    engine.engineRecheck();
  } catch (error) {
    console.warn('[engine] 재확인 실패', String(error));
  }
}

/**
 * 친구가 내 지도를 보기 시작함(소켓 watch-mode·LIVE 푸시) → LIVE (설계서 10장).
 * 시간·간격은 엔진 원격 설정값을 씁니다 (0 = 기본)
 */
export function engineLive(on: boolean, reason: 'live' | 'sos' = 'live') {
  if (!engine) return;
  try {
    if (on) engine.engineStartLive(reason === 'sos' ? 30 * 60 : 0, reason === 'sos' ? 2 : 0, reason);
    else engine.engineStopLive(reason === 'sos' ? 'SOS 끝' : '보는 사람 없음');
  } catch (error) {
    console.warn('[engine] LIVE 전환 실패', String(error));
  }
}

/**
 * 서버가 보낸 엔진 신호 푸시 (데이터만, engine=1). LIVE 요청이면 켭니다 (설계서 10장 4·5번).
 * 엔진 신호였으면 true — 알림으로 띄우지 않습니다
 */
export function handleEnginePush(data: unknown): boolean {
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.engine !== '1') return false;
  if (d.type === 'live') engineLive(true);
  return true;
}

/** 숨김 모드 '서버에도 안 보내기' (WBS 12.7) */
export function enginePaused(paused: boolean) {
  try {
    engine?.engineSetPaused(paused);
  } catch {
    // 엔진이 없는 빌드
  }
}

/** 엔진 상태 (설정 > 위치 상태 점검·지도 배지). 엔진이 없으면 null */
export function useEngineStatus(): EngineStatus | null {
  const [status, setStatus] = useState<EngineStatus | null>(() => engineStatus());
  useEffect(() => {
    if (!engine) return;
    setStatus(engineStatus());
    const sub = engine.addListener('onEngineStatus', setStatus);
    // 서비스가 꺼져 있으면 이벤트가 오지 않으니 가끔 직접 읽습니다
    const timer = setInterval(() => setStatus(engineStatus()), 15_000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, []);
  return status;
}
