import { useIsFocused } from 'expo-router';
import { forwardRef, lazy, Suspense, useEffect, useRef, useState, type Ref } from 'react';

import { StyleSheet, View } from 'react-native';

import { distanceM } from '@/features/location/geo';
import type { LatLng } from '@/types/models';

import { GoogleMapImpl } from './GoogleMapImpl';
import { NaverMapImpl } from './NaverMapImpl';
import { isKoreanSystem, resolveMapProvider } from './region';
import type { MapImplHandle, MapImplProps } from './types';
import { DEMO_UNLOCK_MAPS } from '@/features/policy/policies';
import { usePlan } from '@/features/policy/usePlan';
import { usePreferencesStore } from '@/stores/preferencesStore';

export type { MapCircleItem, MapMarkerItem, MapPolylineItem } from './types';
export type AppMapViewHandle = MapImplHandle;

type AppMapViewProps = Omit<MapImplProps, 'initialDelta' | 'mapType' | 'nightMode'> & {
  /** 처음 확대 정도 (위도 범위). 작을수록 확대 */
  initialDelta?: number;
};

const DEFAULT_DELTA = 0.012; // 약 1.3km 범위

/** 가운데 좌표가 이보다(m) 덜 움직였으면 같은 자리로 봅니다 (아래 onCenterChange) */
const SAME_CENTER_M = 1;

/** 앱이 Mapbox 로 켜질 때 지도 화면이 보인 뒤 이만큼 쉬었다 붙입니다 (아래 mapboxSettled) */
const MAPBOX_SETTLE_MS = 400;

/**
 * 해외 지도는 필요할 때만 불러옵니다.
 *
 * 그냥 import 하면 국내에서만 쓰는 사람도 앱이 켜질 때 Mapbox 네이티브 지도가 함께 올라옵니다.
 * 안 쓰는 지도 표면이 떠 있으면 다른 화면을 뚫고 비쳐 보이는 문제가 생깁니다 (09-21 확인).
 */
// 토큰이 들어간 뒤에 지도를 그립니다 (MapboxImpl 의 mapboxReady 설명)
const MapboxImpl = lazy(async () => {
  const m = await import('./MapboxImpl');
  await m.mapboxReady;
  return { default: m.MapboxImpl };
});

/**
 * 지도를 바꾸기 전에 마커를 먼저 걷어 내는 시간(ms).
 *
 * **네이버 지도는 마커가 붙은 채로 화면에서 내려가면 앱이 죽습니다.**
 * 네이버 SDK 는 마커를 "지도가 준비된 다음에" 등록하는데, 준비가 끝나기 전에 화면이
 * 내려가면 SDK 쪽 마커 목록은 빈 채로 남습니다. 그 뒤 리액트가 "1번 마커를 떼라"고 하면
 * 없는 것을 찾다가 터집니다
 * (`RNCNaverMapViewManager.getChildAt` → IndexOutOfBounds, 2026-09-29 폰에서 확인).
 *
 * 그래서 지도를 바꿀 때는 **마커 없는 지도**를 아주 잠깐 먼저 그려서
 * 마커를 정상적으로 떼어 낸 뒤에 바꿉니다. 눈에는 보이지 않는 시간입니다.
 */
const MARKER_CLEANUP_MS = 60;

/**
 * 지도 공통 컴포넌트.
 * 화면은 이것만 사용하고, 지도 SDK 는 GoogleMapImpl / NaverMapImpl 안에서만 다룹니다.
 * 어떤 지도를 쓸지는 지금 위치·설정·등급이 함께 정합니다 (규칙은 region.ts).
 */
/**
 * 이 자리에서 실제로 쓰는 지도. 설정·등급·위치가 함께 정합니다 (규칙은 region.ts).
 * 지도 화면 밖에서도 씁니다 — 거리뷰 버튼은 네이버 지도일 때만 보입니다.
 */
export function useMapProvider(center: AppMapViewProps['initialCenter']) {
  const mapProvider = usePreferencesStore((s) => s.mapProvider);
  const { can } = usePlan();
  // 프리미엄 지도는 유료 등급에서만. 등급이 바뀌면 자동으로 기본 지도로 돌아갑니다
  return resolveMapProvider({
    center,
    preferred: mapProvider === 'os' ? 'google' : mapProvider,
    premium: can('premiumMap'),
    overseas: can('overseasMap'),
    koreanSystem: isKoreanSystem(),
    unlocked: DEMO_UNLOCK_MAPS,
  });
}

export const AppMapView = forwardRef<AppMapViewHandle, AppMapViewProps>(function AppMapView(props, ref: Ref<AppMapViewHandle>) {
  const { mapType, mapTheme, mapDimension } = usePreferencesStore();
  const provider = useMapProvider(props.initialCenter);
  /**
   * 지금 화면에 떠 있는 지도. 설정에서 바꿔도 곧바로 갈아 끼우지 않습니다.
   *
   * **안 보이는 동안에는 바꾸지 않습니다.** 설정 화면에서 지도를 고르면 그 뒤에 가려져
   * 있는 지도 탭도 같이 바뀌는데, 가려진 지도는 네이버 SDK 초기화를 끝내지 못한 상태라
   * 그대로 내리면 앱이 죽습니다. 지도 탭으로 돌아왔을 때 바꿉니다.
   */
  const focused = useIsFocused();
  const [shown, setShown] = useState(provider);
  /**
   * 3D (설정 > 지도). 구글·Mapbox 는 그 자리에서 기울지만, 네이버는 카메라 이동에 기울기를 넘길 수 없어
   * 지도를 새로 띄워야 합니다. 그래서 네이버는 지도 제공을 바꿀 때처럼 화면이 보일 때 갈아 끼웁니다
   */
  const tilted = mapDimension === '3d';
  const [shownTilted, setShownTilted] = useState(tilted);
  const swapping = shown !== provider || (shown === 'naver' && shownTilted !== tilted);

  useEffect(() => {
    if (!swapping || !focused) return;
    const timer = setTimeout(() => {
      setShown(provider);
      setShownTilted(tilted);
    }, MARKER_CLEANUP_MS);
    return () => clearTimeout(timer);
  }, [swapping, focused, provider, tilted]);

  /**
   * **Mapbox 는 지도 화면이 보인 뒤에 붙입니다.** 앱이 Mapbox 로 켜지면 지도가 스타일을 불러오지 않고
   * 빈 화면으로 남았습니다. 다른 지도에서 바꿔 들어올 때(화면이 보이는 상태에서 잠깐 쉬었다 붙음)는
   * 늘 됐습니다 — 켤 때도 같은 길로 가게 합니다 (2026-10-08).
   */
  const [mapboxSettled, setMapboxSettled] = useState(false);
  // 마지막으로 화면에 알린 가운데 좌표 (아래 onCenterChange)
  const lastCenter = useRef<LatLng | null>(null);
  useEffect(() => {
    if (!focused || mapboxSettled) return;
    const timer = setTimeout(() => setMapboxSettled(true), MAPBOX_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [focused, mapboxSettled]);
  if (shown === 'mapbox' && !mapboxSettled) return <View style={props.style ?? StyleSheet.absoluteFill} />;

  /**
   * 가운데 좌표는 실제로 옮겨졌을 때만 넘깁니다 (12-15 대표 피그마: 네이버·Mapbox 에서 안심존 주소가 안 바뀌거나 좌표로 나옴).
   * 네이버·Mapbox 는 지도가 멈춘 뒤에도 타일을 다 그리면 같은 자리를 또 알려 주는데, 그때마다 주소 찾기가 새로 시작됐습니다
   */
  const onCenterChange = props.onCenterChange
    ? (center: LatLng) => {
        const last = lastCenter.current;
        if (last && distanceM(last, center) < SAME_CENTER_M) return;
        lastCenter.current = center;
        props.onCenterChange?.(center);
      }
    : undefined;

  const Impl = shown === 'naver' ? NaverMapImpl : shown === 'mapbox' ? MapboxImpl : GoogleMapImpl;
  const map = (
    <Impl
      // 네이버는 3D 를 바꾸면 새로 띄웁니다 (위 설명)
      key={shown === 'naver' ? `naver-${shownTilted}` : shown}
      ref={ref}
      {...props}
      onCenterChange={onCenterChange}
      // 바꾸는 중에는 마커·원·선을 잠깐 걷어 냅니다
      markers={swapping ? undefined : props.markers}
      circles={swapping ? undefined : props.circles}
      polylines={swapping ? undefined : props.polylines}
      initialDelta={props.initialDelta ?? DEFAULT_DELTA}
      mapType={mapType}
      nightMode={mapTheme === 'dark'}
      tilted={shown === 'naver' ? shownTilted : tilted}
    />
  );

  // Mapbox 만 나중에 불러오므로 그때만 기다림 처리가 필요합니다
  return shown === 'mapbox' ? <Suspense fallback={null}>{map}</Suspense> : map;
});
