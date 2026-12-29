import { NaverMapCircleOverlay, NaverMapMarkerOverlay, NaverMapPathOverlay, NaverMapView, type NaverMapViewRef } from '@mj-studio/react-native-naver-map';
import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { PixelRatio, StyleSheet, View } from 'react-native';

import { anchorFor, iconSizeDp, useMarkerPress } from './markerPress';
import { usePinImageReady } from './PinMarker';
import { isNullIsland } from './region';
import { MarkerRenderContext, spriteSizeDp } from './spriteClock';
import { LiveSprite } from './StatusBadge';
import type { SpriteSheet } from './spriteTypes';
import type { MapImplProps, MapImplHandle, MapMarkerItem } from './types';
import type { Preferences } from '@/stores/preferencesStore';
import type { LatLng } from '@/types/models';

/** 앱 설정의 지도 유형 → 네이버 지도 타입 */
const MAP_TYPES: Record<Preferences['mapType'], 'Basic' | 'Satellite' | 'Terrain'> = {
  road: 'Basic',
  satellite: 'Satellite',
  terrain: 'Terrain',
};

/** 위도 범위(delta) → 줌 레벨. delta 가 작을수록 확대 */
/** 3D 로 볼 때 기울기 (도) */
const TILT = 45;
const zoomOf = (delta: number) => Math.min(21, Math.max(4, Math.log2(360 / delta) - 1));
/** 여러 곳을 한 화면에 맞출 때(fitTo) 위아래·양옆에 더하는 여유 (범위의 비율) */
const FIT_MARGIN = 0.2;
/** 마커 내용을 재는 판의 너비 (dp). 이름표·배지가 이보다 넓을 일은 없습니다 */
const MEASURE_WIDTH = 400;

type Size = { width: number; height: number };

/**
 * 네이버 지도 (유료 등급 전용, WBS 4.4·10.5).
 * 화면은 AppMapView 만 사용하고, 네이버 SDK 는 이 파일에서만 다룹니다.
 *
 * **마커는 구글 지도와 똑같이 그립니다** (2026-10-07, 피그마는 지도 종류별 마커가 따로 없음).
 * 캐릭터 핀은 그림 파일, 이름 핀·배지는 뷰입니다. 커스텀 뷰는 **넘겨준 크기대로** 구워지므로
 * 그려진 크기를 재서 넘깁니다. 구글과 다른 점: 띄우기는 여백으로, 움직이는 그림은 뷰 안에서 (아래 설명).
 */
export const NaverMapImpl = forwardRef<MapImplHandle, MapImplProps>(function NaverMapImpl(
  { initialCenter, markers = [], circles = [], polylines = [], padding, onPress, interactive = true, onCenterChange, onUserGesture, onVisibleDelta, onVisibleArea, initialDelta, mapType, nightMode, traffic, tilted = false, style },
  ref,
) {
  const mapRef = useRef<NaverMapViewRef>(null);
  /**
   * 네이버는 지도 위 손가락이 RN 뷰로 오지 않습니다 (onTouchStart 가 불리지 않음, 10-07 폰에서 확인).
   * 대신 지도 탭 이벤트에 **탭한 자리(x, y, 픽셀)**가 들어 있어 그것으로 판정합니다.
   * 마커를 눌러도 지도 탭이 오도록 라이브러리를 고쳤습니다 (patches/@mj-studio+react-native-naver-map) —
   * 원래는 마커가 탭을 먹어서 지도 탭이 오지 않고, 마커 탭에는 자리가 없었습니다.
   */
  const press = useMarkerPress({
    project: async (c) => {
      const r = await mapRef.current?.coordinateToScreen(c);
      return r?.isValid ? { x: r.screenX, y: r.screenY } : null;
    },
    markers,
    onMapPress: onPress,
  });

  /**
   * 3D (설정 > 지도): 지도를 기울입니다. 네이버는 건물 레이어가 켜져 있어 입체로 보입니다.
   * 라이브러리의 카메라 이동(animateCameraTo)은 기울기를 넘기지 않아서, 지도를 띄울 때 적용합니다 (바꾸면 AppMapView 가 새로 띄움)
   */
  const tilt = tilted ? TILT : 0;

  useImperativeHandle(ref, () => ({
    moveTo: (coordinate, zoomDelta) => mapRef.current?.animateCameraTo({ ...coordinate, zoom: zoomOf(zoomDelta ?? initialDelta), duration: 400 }),
    // 줌을 넘기지 않으면 지금 확대 정도 그대로 옮깁니다
    panTo: (coordinate) => mapRef.current?.animateCameraTo({ latitude: coordinate.latitude, longitude: coordinate.longitude, duration: 400 }),
    unproject: async (point) => {
      const r = await mapRef.current?.screenToCoordinate({ screenX: point.x, screenY: point.y }).catch(() => null);
      return r?.isValid ? { latitude: r.latitude, longitude: r.longitude } : null;
    },
    fitTo: (coordinates) => {
      if (coordinates.length === 0) return;
      const lats = coordinates.map((c) => c.latitude);
      const lngs = coordinates.map((c) => c.longitude);
      // 구글·Mapbox 처럼 가장자리에 여유를 둡니다. 꼭 맞추면 끝에 있는 친구 핀이 화면 밖·버튼 뒤로 잘렸습니다 (12-15 대표 피그마 '모든 친구 보기')
      const latSpan = Math.max(0.002, Math.max(...lats) - Math.min(...lats));
      const lngSpan = Math.max(0.002, Math.max(...lngs) - Math.min(...lngs));
      mapRef.current?.animateRegionTo({
        latitude: Math.min(...lats) - latSpan * FIT_MARGIN,
        longitude: Math.min(...lngs) - lngSpan * FIT_MARGIN,
        latitudeDelta: latSpan * (1 + 2 * FIT_MARGIN),
        longitudeDelta: lngSpan * (1 + 2 * FIT_MARGIN),
        duration: 400,
      });
    },
  }));

  return (
    // 손가락이 닿은 자리를 받아 둡니다. 누가 눌렸는지는 useMarkerPress 가 판정합니다
    <View ref={press.frameRef} style={style ?? StyleSheet.absoluteFill} onTouchStart={press.onTouchStart} onLayout={press.onFrameLayout}>
      <NaverMapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        // SurfaceView 는 다른 탭 화면 위로 비쳐 보였습니다 (대표 리포트 72, 갤러리 탭에 지도가 겹침). 띄운 뒤에는 못 바꿉니다
        isUseTextureViewAndroid
        initialCamera={{ ...initialCenter, zoom: zoomOf(initialDelta), tilt }}
        mapType={MAP_TYPES[mapType]}
        // 바텀시트·광고 등에 가려지는 만큼 지도 안쪽 여백
        mapPadding={padding}
        isNightModeEnabled={nightMode}
        // 네이버 지도의 실시간 교통정보 레이어. 건물 레이어는 기본값(켜짐)을 지킵니다
        layerGroups={{ BUILDING: true, TRAFFIC: !!traffic, TRANSIT: false, BICYCLE: false, MOUNTAIN: false, CADASTRAL: false }}
        // 대표 리포트 4차: 네이버 나침반이 왼쪽 위, 지도 탭 SOS 버튼 밑에 그려져 나침반을 누르면 SOS 화면이 열렸습니다.
        // 구글·Mapbox 는 이미 꺼 두었습니다
        isShowCompass={false}
        isShowScaleBar={false}
        isShowZoomControls={false}
        isShowLocationButton={false}
        isScrollGesturesEnabled={interactive}
        isZoomGesturesEnabled={interactive}
        isRotateGesturesEnabled={interactive}
        isTiltGesturesEnabled={interactive}
        // 탭 위치는 픽셀로 옵니다 (좌표 변환 coordinateToScreen 은 dp). dp 로 맞춥니다
        onTapMap={(e) => press.resolveAt({ x: e.x / PixelRatio.get(), y: e.y / PixelRatio.get() })}
        onCameraIdle={
          onVisibleDelta || onVisibleArea || onCenterChange
            ? (e) => {
                // 가운데 좌표는 멈췄을 때 한 번만 알립니다 (아래 onCameraChanged 설명)
                if (onCenterChange && !isNullIsland(e)) onCenterChange({ latitude: e.latitude, longitude: e.longitude });
                onVisibleDelta?.(e.region.latitudeDelta);
                // region 의 위도·경도는 남서쪽 모서리입니다
                onVisibleArea?.({
                  south: e.region.latitude,
                  west: e.region.longitude,
                  north: e.region.latitude + e.region.latitudeDelta,
                  east: e.region.longitude + e.region.longitudeDelta,
                });
              }
            : undefined
        }
        /*
          12-15 대표 피그마: 네이버 지도에서 안심존 자리를 고르면 '주소 확인 중' 이 한참 가다 좌표로 나왔습니다 (구글은 잘 됨).
          네이버 카메라 변경은 끄는 동안 매 장면마다 와서, 가운데 좌표를 여기서 알리면 주소 찾기가 수십 번 새로 시작되고
          (서버·기기 주소 찾기가 밀려 결국 좌표로 끝남) 앞의 것은 모두 버려졌습니다. 구글처럼 멈췄을 때(onCameraIdle)만 알립니다.
          여기서는 손으로 움직였는지만 봅니다
        */
        onCameraChanged={
          onUserGesture
            ? (e) => {
                if (e.reason === 'Gesture') onUserGesture();
              }
            : undefined
        }
      >
        {circles.map((c) => (
          <NaverMapCircleOverlay
            key={c.id}
            latitude={c.center.latitude}
            longitude={c.center.longitude}
            radius={c.radiusM}
            color={c.fillColor}
            outlineColor={c.strokeColor}
            outlineWidth={1}
          />
        ))}
        {/* 네이버 경로선은 좌표가 2개 미만이면 앱이 죽습니다 (NaverMapJSError) — 오늘 위치가 한 점뿐일 때 등 */}
        {polylines.filter((p) => p.coordinates.length >= 2).map((p) => (
          <NaverMapPathOverlay key={p.id} coords={p.coordinates} width={p.width ?? 6} color={p.color} outlineWidth={0} />
        ))}
        {/*
          네이버는 커스텀 뷰를 넘겨준 크기대로 **계속 다시 그려 줍니다** (ViewChangesTracker).
          그래서 움직이는 그림을 배지 안에서 바로 돌립니다 (구글처럼 그림 마커를 따로 겹치지 않음).
        */}
        <MarkerRenderContext.Provider value="live">
          {markers.map((m) => {
            // **key 에 zIndex 를 넣지 않습니다.** 친구를 누를 때마다 마커를 떼고 다시 붙이다 앱이 꺼졌습니다
            // (대표 리포트 4, 네이버 SDK 마커 목록과 어긋나는 RNCNaverMapView.removeOverlay 경로).
            // 네이버는 zIndex 를 나중에 바꿔도 지도에 그대로 들어가서 새로 만들 필요가 없습니다
            const key = m.id;
            if (m.sprite) return <NaverSprite key={key} coordinate={m.coordinate} sheet={m.sprite.sheet} offset={m.sprite.offset} zIndex={m.zIndex} />;
            return <NaverItem key={key} item={m} onSize={(size) => press.setSize(m.id, size)} />;
          })}
        </MarkerRenderContext.Provider>
      </NaverMapView>
    </View>
  );
});

/**
 * 마커 하나. 그림 파일이면 그대로, 뷰면 그려진 크기를 재서 그 크기로 굽게 합니다.
 * 마커 자체 누름은 쓰지 않고 지도 판정(useMarkerPress)으로 보냅니다 — 겹친 아래 사람을 누를 수 있게.
 *
 * **띄우기(lift)는 아래 여백으로 줍니다.** 네이버는 0~1 을 넘는 anchor 를 1 로 잘라서, 구글처럼
 * anchor 로 띄우면 배지가 핀에 겹쳤습니다 (2026-10-07 폰에서 확인). 네이버는 뷰를 넘겨준 크기대로
 * 다시 그려 주므로 여백이 빠지는 일이 없습니다.
 */
function NaverItem({ item, onSize }: { item: MapMarkerItem; onSize?: (size: Size) => void }) {
  const [box, setBox] = useState<Size | null>(null);
  // 사진 핀 그림을 다 받기 전에는 이름 핀 뷰로 (PinMarker usePinImageReady, 대표 리포트 66)
  const imageReady = usePinImageReady(item.iconImage);
  const common = {
    latitude: item.coordinate.latitude,
    longitude: item.coordinate.longitude,
    zIndex: item.zIndex,
    isHideCollidedSymbols: false,
    isHideCollidedMarkers: false,
    isHideCollidedCaptions: false,
  };

  if (item.iconImage && (imageReady || !item.children)) {
    const size = iconSizeDp(item.iconImage);
    // 사진 프로필 핀은 인터넷 주소라 네이버 지도 형식({ httpUri })으로 넘깁니다
    const image = typeof item.iconImage === 'object' && item.iconImage.uri ? { httpUri: item.iconImage.uri } : (item.iconImage as number);
    return <NaverMapMarkerOverlay {...common} image={image} width={size?.width} height={size?.height} anchor={anchorFor(item, size)} />;
  }

  const lift = item.lift ?? 0;
  return (
    <NaverMapMarkerOverlay
      {...common}
      width={box?.width ?? 1}
      height={box?.height ?? 1}
      anchor={item.lift != null ? { x: item.anchor?.x ?? 0.5, y: 1 } : (item.anchor ?? { x: 0.5, y: 0.5 })}
    >
      {/*
        위치를 고정해 두면 내용 크기만큼만 잡힙니다 (마커 크기에 늘어나지 않게). 이 크기로 굽습니다.
        **넓은 판 위에서 잽니다.** 마커는 처음에 1x1 이라, 그 안에서 재면 글자가 든 마커(안심존 이름표)가
        1 너비에 맞춰 줄어든 채로 굳어 이름이 빈 검은 상자로 보였습니다 (10-13 폰에서 확인)
      */}
      <View style={styles.measure} pointerEvents="none">
        <View
          collapsable={false}
          style={lift ? { paddingBottom: lift } : null}
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            if (box?.width === width && box?.height === height) return;
            setBox({ width, height });
          }}
        >
          {/* 누름 판정용 크기는 여백을 뺀 내용만 (useMarkerPress 가 lift 를 따로 더합니다) */}
          <View collapsable={false} onLayout={(e) => onSize?.({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
            {item.children}
          </View>
        </View>
      </View>
    </NaverMapMarkerOverlay>
  );
}

/**
 * 움직이는 그림 마커(발자국). 네이버는 anchor 를 0~1 로 잘라서, 그림을 offset 만큼 옮긴 자리에
 * 놓을 수 있게 **좌표를 가운데로 하는 투명한 판** 위에 그립니다. 판은 계속 다시 그려집니다.
 */
function NaverSprite({ coordinate, sheet, offset, zIndex }: { coordinate: LatLng; sheet: SpriteSheet; offset: { x: number; y: number }; zIndex?: number }) {
  const size = spriteSizeDp(sheet);
  const width = 2 * (Math.abs(offset.x) + size.width / 2);
  const height = 2 * (Math.abs(offset.y) + size.height / 2);
  return (
    <NaverMapMarkerOverlay
      latitude={coordinate.latitude}
      longitude={coordinate.longitude}
      width={width}
      height={height}
      anchor={{ x: 0.5, y: 0.5 }}
      zIndex={zIndex}
      isHideCollidedSymbols={false}
      isHideCollidedMarkers={false}
    >
      <View collapsable={false} style={{ width, height }}>
        <View style={{ position: 'absolute', left: width / 2 + offset.x - size.width / 2, top: height / 2 + offset.y - size.height / 2 }}>
          <LiveSprite sheet={sheet} />
        </View>
      </View>
    </NaverMapMarkerOverlay>
  );
}

const styles = StyleSheet.create({
  measure: { position: 'absolute', left: 0, top: 0, width: MEASURE_WIDTH, alignItems: 'flex-start' },
});
