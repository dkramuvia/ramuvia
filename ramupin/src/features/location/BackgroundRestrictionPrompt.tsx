import Storage from 'expo-sqlite/kv-store';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Linking, Platform } from 'react-native';

import { getBackgroundState } from '../../../modules/ramupin-gps';
import { Popup } from '@/components/ui';

type Kind = 'restricted' | 'optimized';

/**
 * 같은 안내를 다시 띄우기까지 기다리는 시간.
 * - 제한: 위치가 아예 안 가므로 자주 (앱을 열 때마다 뜨면 귀찮아서 끄게 되니 6시간)
 * - 최적화(기본값): 삼성 절전에 걸리면 몇 시간씩 멈추고, 실시간 요청 푸시도 늦게 닿습니다
 *   (12-19 A38 4분 40초). 예전에는 사흘에 한 번이었지만 12-24 대표 결정 '설정이 안 되면 메시지로 보여 줌'으로
 *   제한과 같이 6시간에 한 번
 */
const QUIET_MS: Record<Kind, number> = {
  restricted: 6 * 60 * 60_000,
  optimized: 6 * 60 * 60_000,
};

/** 마지막으로 보인 시각. 앱을 다시 켜도 기다리게 기기에 남기고, 처음 한 번만 읽어 둡니다 */
const shownKey = (kind: Kind) => `bg-prompt-at-${kind}`;
let shownAt: Record<Kind, number> | null = null;

function loadShownAt(): Record<Kind, number> {
  if (!shownAt) {
    const read = (kind: Kind) => {
      try {
        return Number(Storage.getItemSync(shownKey(kind)) ?? 0) || 0;
      } catch {
        return 0;
      }
    };
    shownAt = { restricted: read('restricted'), optimized: read('optimized') };
  }
  return shownAt;
}

function markShown(kind: Kind, at: number) {
  loadShownAt()[kind] = at;
  Storage.setItem(shownKey(kind), String(at)).catch(() => undefined);
}

/**
 * 백그라운드 실행이 막혀 있으면 안내 (대표 리포트 4차).
 *
 * S23 에서 라무핀 배터리 설정이 '제한'이라 화면을 끄면 위치가 안 갔고, 친구 히스토리에
 * "위치가 30분 동안 확인되지 않아요" 가 하루 여러 번 쌓였습니다. 앱은 이 상태를 알리지 않았습니다.
 * 앱을 열 때·다시 볼 때 확인해 '제한 없음'으로 바꾸도록 설정 화면으로 보냅니다.
 *
 * 12-04 이동수신 보고서 문제 1: '최적화'(기본값) 상태에서도 화면을 끈 채 두면 3~5시간씩 위치가
 * 안 올라갔습니다. 그래서 '최적화'여도 '제한 없음'을 권합니다 (덜 자주).
 */
export function BackgroundRestrictionPrompt() {
  const { t } = useTranslation();
  const [kind, setKind] = useState<Kind | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const check = () => {
      const state = getBackgroundState();
      if (!state) return;
      const next: Kind | null = state.restricted ? 'restricted' : state.optimized ? 'optimized' : null;
      if (!next) return;
      const now = Date.now();
      if (now - loadShownAt()[next] < QUIET_MS[next]) return;
      markShown(next, now);
      setKind(next);
    };
    check();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') check();
    });
    return () => sub.remove();
  }, []);

  const prefix = kind === 'optimized' ? 'bgRestrict.optimized' : 'bgRestrict';
  return (
    <Popup
      visible={kind !== null}
      title={t(`${prefix}.title`)}
      message={t(`${prefix}.message`)}
      confirmLabel={t('bgRestrict.open')}
      onConfirm={() => {
        setKind(null);
        // 앱 정보 화면 › 배터리 에서 '제한 없음'을 고릅니다
        void Linking.openSettings();
      }}
      cancelLabel={t('bgRestrict.later')}
      onCancel={() => setKind(null)}
    />
  );
}
