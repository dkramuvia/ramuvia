import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { AppText } from '@/components/ui';
import { env } from '@/config/env';
import { makeStyles, useColors } from '@/theme';
import type { LatLng } from '@/types/models';

/**
 * 네이버 로드뷰(거리뷰).
 * 네이버 모바일 SDK 에는 파노라마가 없어서, 지도 JS API 의 panorama 모듈을 WebView 로 띄웁니다.
 * 네이버 클라우드 콘솔 > Application > Web 서비스 URL 에 localhost 가 등록되어 있어야 합니다.
 *
 * **페이지 주소는 https** 여야 합니다. 네이버 지도 JS 는 페이지가 http 면 지도·로드뷰 데이터도
 * http 로 받는데, 배포용 앱은 http 통신을 막아서 "불러오는 중"에서 멈췄습니다
 * (개발용 앱만 http 를 허용해서 그때는 됐습니다 — 10-12).
 */

/** 이 시간 안에 로드뷰가 안 뜨면 실패로 봅니다 */
const LOAD_TIMEOUT_MS = 15000;

type Status = 'loading' | 'ready' | 'no-coverage' | 'error';

/** 새 키(ncpKeyId)와 이전 키(ncpClientId) 둘 다 시도합니다 */
const panoramaHtml = (clientId: string, { latitude, longitude }: LatLng) => `<!doctype html>
<html><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<style>html,body,#pano{margin:0;padding:0;width:100%;height:100%;background:#000}</style>
</head><body><div id="pano"></div>
<script>
  var KEY = ${JSON.stringify(clientId)};
  var POS = { lat: ${latitude}, lng: ${longitude} };
  // 키가 이 주소에 등록되어 있지 않으면 네이버가 이 함수를 부릅니다
  window.navermap_authFailure = function () { send('error', 'auth'); };
  window.onerror = function (m) { send('error', String(m)); };
  var send = function (type, message) {
    window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({ type: type, message: message }));
  };
  var start = function () {
    try {
      var pano = new naver.maps.Panorama('pano', {
        position: new naver.maps.LatLng(POS.lat, POS.lng),
        pov: { pan: 0, tilt: 0, fov: 100 },
        flightSpot: true,
        logoControl: true,
        zoomControl: false,
      });
      naver.maps.Event.addListener(pano, 'init', function () { send('ready'); });
      naver.maps.Event.addListener(pano, 'init_error', function () { send('no-coverage'); });
    } catch (e) {
      send('error', String(e));
    }
  };
  // 키 이름이 콘솔 종류에 따라 달라서, 실패하면 다른 이름으로 한 번 더 시도합니다
  var load = function (param, next) {
    var s = document.createElement('script');
    s.src = 'https://oapi.map.naver.com/openapi/v3/maps.js?' + param + '=' + encodeURIComponent(KEY) + '&submodules=panorama';
    s.onload = function () { (window.naver && window.naver.maps && window.naver.maps.Panorama) ? start() : next(); };
    s.onerror = next;
    document.head.appendChild(s);
  };
  load('ncpKeyId', function () {
    load('ncpClientId', function () { send('error', '지도 키를 불러오지 못했습니다'); });
  });
</script></body></html>`;

export function StreetViewWeb({ coordinate, onStatusChange }: { coordinate: LatLng; onStatusChange?: (status: Status) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [status, setStatus] = useState<Status>('loading');
  const clientId = env.map.naverClientId;
  const html = useMemo(() => panoramaHtml(clientId, coordinate), [clientId, coordinate]);

  // 네이버가 아무 소식도 주지 않으면 계속 "불러오는 중"으로 남지 않게 합니다
  useEffect(() => {
    if (status !== 'loading') return;
    const timer = setTimeout(() => update('error'), LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const update = (next: Status) => {
    setStatus(next);
    onStatusChange?.(next);
  };

  if (!clientId) return <Notice text={t('streetView.noKey')} />;

  return (
    <View style={styles.container}>
      <WebView
        // baseUrl 을 localhost 로 두어야 네이버 콘솔에 등록한 Web 서비스 URL 과 맞습니다. https 인 이유는 맨 위 설명
        source={{ html, baseUrl: 'https://localhost' }}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        // 로드뷰는 화면을 꽉 채워야 해서 확대/축소 UI 를 숨깁니다
        scalesPageToFit={false}
        onMessage={(e) => {
          try {
            const data = JSON.parse(e.nativeEvent.data) as { type: Status };
            update(data.type);
          } catch {
            update('error');
          }
        }}
        onError={() => update('error')}
        style={styles.web}
      />
      {status === 'loading' ? <Notice text={t('streetView.loading')} /> : null}
      {status === 'no-coverage' ? <Notice text={t('streetView.noCoverage')} /> : null}
      {status === 'error' ? <Notice text={t('streetView.loadFailed')} /> : null}
    </View>
  );
}

function Notice({ text }: { text: string }) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View style={styles.notice}>
      <AppText variant="body1" color={colors.white}>
        {text}
      </AppText>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  container: { flex: 1, backgroundColor: colors.black },
  web: { flex: 1, backgroundColor: colors.black },
  notice: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.black,
  },
}));
