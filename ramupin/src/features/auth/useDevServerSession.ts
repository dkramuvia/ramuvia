import { useEffect, useState } from 'react';

import { authApi } from '@/api/endpoints/auth';
import { mockMe } from '@/api/mock/data';
import { env, isLive } from '@/config/env';
import { useAuthStore } from '@/stores/authStore';
import { getDeviceInput } from './device';
import { applyLoginResult, restoreSession, type LoginOutcome } from './session';
import { secureStorage } from './secureStorage';

export type DevSessionState = 'idle' | 'connecting' | 'connected' | 'verify' | 'failed';

const TIMEOUT_MS = 6000;

/**
 * 개발용 서버 로그인 (시드 사용자 EXPO_PUBLIC_DEV_LOGIN_PUBLIC_ID).
 * 다른 기기에서 로그인한 계정이면 새 기기 문자 인증 화면으로 보냅니다. (true = 로그인 완료)
 */
export async function devServerLogin(): Promise<LoginOutcome> {
  const result = await authApi.devLogin(env.devLoginPublicId, await getDeviceInput());
  return applyLoginResult(result);
}

/** 서버에 연결하지 못했을 때 목업 사용자로 진행 */
function fallbackToMock() {
  const store = useAuthStore.getState();
  store.signIn('dev-token', mockMe);
  store.completeOnboarding();
}

const RETRY_MS = 15_000;
const RETRY_MAX = 40;

/**
 * 저장된 로그인이 있는데 통신이 안 돼 복원하지 못했을 때 (주행 중 신호 약함 등).
 * 서버가 세션을 끊은 경우가 아니면 refresh token 이 남아 있으므로, 로그인 화면을 보여 주는 동안
 * 뒤에서 다시 복원해 봅니다. 되면 저절로 원래 계정으로 들어갑니다.
 * 12-19 주행 시험: 로그인 화면으로 튕겨 급하게 다른 계정으로 로그인 → 계정이 섞임
 */
async function retryRestoreLater() {
  if (!(await secureStorage.get('refreshToken').catch(() => null))) return;
  let tries = 0;
  const tick = async () => {
    // 그 사이 직접 로그인했거나 로그아웃(토큰 삭제)됐으면 그만
    if (useAuthStore.getState().accessToken) return;
    if (!(await secureStorage.get('refreshToken').catch(() => null))) return;
    if (await restoreSession().catch(() => false)) return;
    if (++tries < RETRY_MAX) setTimeout(() => void tick(), RETRY_MS);
  };
  setTimeout(() => void tick(), RETRY_MS);
}

/**
 * 개발 중 로그인 건너뛰기 + 서버 연결(auth) 이 켜져 있으면 앱 시작 시
 * 저장된 로그인을 복원하거나, 없으면 서버 개발용 로그인을 합니다.
 * 서버가 꺼져 있으면 목업 사용자로 진행합니다.
 * TODO(로그인 단계): 실제 로그인이 붙으면 복원만 남기고 개발용 로그인은 삭제
 */
export function useDevServerSession(): DevSessionState {
  const enabled = isLive('auth');
  const [state, setState] = useState<DevSessionState>(enabled ? 'connecting' : 'idle');

  useEffect(() => {
    if (!enabled) return;
    let finished = false;
    const finish = (next: DevSessionState) => {
      if (finished) return false;
      finished = true;
      setState(next);
      return true;
    };
    const timer = setTimeout(() => {
      if (finish('failed')) {
        console.warn(`[session] 서버(${env.apiBaseUrl}) 응답 없음`);
        // 개발용 건너뛰기가 켜져 있을 때만 목업 사용자로 진행 (아니면 로그인 화면)
        if (env.devSkipAuth) fallbackToMock();
      }
    }, TIMEOUT_MS);

    (async () => {
      try {
        // 저장된 로그인이 있으면 복원, 없고 개발용 건너뛰기가 켜져 있으면 서버 개발용 로그인
        if (await restoreSession()) {
          finish('connected');
          return;
        }
        if (!env.devSkipAuth) {
          finish('idle');
          void retryRestoreLater();
          return;
        }
        finish((await devServerLogin()) === 'signed-in' ? 'connected' : 'verify');
      } catch (error) {
        if (!env.devSkipAuth) void retryRestoreLater();
        if (finish('failed')) {
          console.warn('[session] 로그인 복원 실패', String(error));
          if (env.devSkipAuth) fallbackToMock();
        }
      } finally {
        clearTimeout(timer);
      }
    })();

    return () => clearTimeout(timer);
  }, [enabled]);

  return state;
}
