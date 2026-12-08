import { useEffect, useState } from 'react';
import { Platform, View } from 'react-native';

import { env } from '@/config/env';

import { ads, startAds, useAdAudience } from './adsCore';

/**
 * 지도 아래 배너 광고 (AdMob, WBS 2.7). 누구에게 보이는지는 adsCore.ts.
 *
 * 그 밖에 띄우지 않는 경우:
 *   - 정식 빌드인데 배너 단위 ID 가 없을 때
 *   - 광고를 못 받아 왔을 때 (빈 자리를 남기지 않습니다, 대표 리포트 83)
 *
 * 개발 빌드에서는 늘 구글 테스트 광고를 씁니다. 개발 중에 진짜 광고를 누르면 AdMob 계정이 정지될 수 있습니다.
 */

/**
 * 처음 광고를 못 받았을 때 다시 시도하기까지 (ms).
 * 12-07 대표: 하단 광고가 사라지고 다시 안 나왔습니다 — 한 번 실패하면 지도 탭을 다시 그릴 때까지 영영 숨겼습니다.
 */
const RETRY_MS = 60_000;

function bannerUnitId() {
  if (!ads) return null;
  if (__DEV__) return ads.TestIds.ADAPTIVE_BANNER;
  const id = Platform.OS === 'ios' ? env.ads.admobIosBannerId : env.ads.admobAndroidBannerId;
  return id || null;
}

export function AdBanner() {
  const audience = useAdAudience();
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  // 한 번이라도 광고를 받았는지. 받은 뒤의 자동 새로고침 실패는 SDK 가 이전 광고를 그대로 두므로 숨기지 않습니다
  const [loaded, setLoaded] = useState(false);
  // 다시 시도할 때마다 올려 배너를 새로 만듭니다
  const [attempt, setAttempt] = useState(0);

  const unitId = bannerUnitId();
  const allowed = audience.banner && !!unitId;
  const { child } = audience;

  useEffect(() => {
    if (!allowed) return;
    let alive = true;
    startAds(child)
      .then(() => alive && setReady(true))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [allowed, child]);

  useEffect(() => {
    if (!failed) return;
    const timer = setTimeout(() => {
      setFailed(false);
      setAttempt((a) => a + 1);
    }, RETRY_MS);
    return () => clearTimeout(timer);
  }, [failed]);

  if (!allowed || !ready || failed || !ads || !unitId) return null;
  const { BannerAd, BannerAdSize } = ads;
  return (
    <View>
      <BannerAd
        key={attempt}
        unitId={unitId}
        size={BannerAdSize.ANCHORED_ADAPTIVE_BANNER}
        requestOptions={{ requestNonPersonalizedAdsOnly: audience.nonPersonalized }}
        onAdLoaded={() => setLoaded(true)}
        // 처음 받기 전에 실패하면 빈 자리를 남기지 않게 숨기고 잠시 뒤 다시 시도합니다 (대표 리포트 83)
        onAdFailedToLoad={() => {
          if (!loaded) setFailed(true);
        }}
      />
    </View>
  );
}
