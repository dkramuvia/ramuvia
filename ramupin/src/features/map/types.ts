import type { ImageURISource } from 'react-native';
import type { ReactNode } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

import type { Preferences } from '@/stores/preferencesStore';
import type { LatLng } from '@/types/models';
import type { SpriteSheet } from './spriteTypes';

/** 지도 위에 올리는 것들 (지도 SDK 와 무관한 공통 모양) */
export interface MapMarkerItem {
  id: string;
  coordinate: LatLng;
  /** 마커 모양 (React 뷰) */
  children: ReactNode;
  /**
   * 뷰 대신 **그림 파일을 마커 아이콘으로** 씁니다 (안드로이드).
   * 뷰를 구워 올리는 방식은 그림이 빠지므로, 캐릭터는 이쪽으로 넣습니다.
   */
  iconImage?: number | ImageURISource;
  /** 마커의 어느 지점을 좌표에 맞출지 (기본 가운데). {x:0.5,y:0} 이면 위쪽 가운데 */
  anchor?: { x: number; y: number };
  /**
   * 마커 **바닥을 좌표보다 이만큼(dp) 위에** 놓습니다 (핀 위 배지). 구운 지도는 그려진 높이를 재서
   * anchor 를 다시 계산합니다 — 높이를 짐작으로 두면 글꼴·기기에 따라 간격이 틀어집니다.
   * `anchor` 는 재기 전까지 쓰는 짐작값입니다.
   */
  lift?: number;
  /**
   * 마커 내용이 바뀌었는지 알려 주는 값 (이름·캐릭터·상태 문구 등을 이어 붙인 문자열).
   * 안드로이드 지도는 마커를 그림으로 구워 두기 때문에, 이 값이 바뀔 때만 다시 굽습니다.
   * 주지 않으면 처음 한 번만 굽습니다 → `TrackedMarker.tsx`
   */
  trackKey?: string;
  onPress?: () => void;
  /** 화면 읽기에서 읽을 이름 (친구 마커 = 닉네임). 없으면 그림 이름이 읽혔습니다 (12-04 A32 리포트 12) */
  accessibilityLabel?: string;
  zIndex?: number;
  /**
   * 이 마커는 **움직이는 그림 하나**입니다 (발자국). `children` 대신 씁니다.
   * `offset` = 좌표에서 그림 가운데까지(dp). 지금은 안드로이드 구글 지도에서만 그립니다.
   */
  sprite?: { sheet: SpriteSheet; offset: { x: number; y: number } };
  /**
   * 배지 마커(BadgeMarker)의 그림 칸에 겹칠 움직이는 그림.
   * 그림을 구워 올리는 지도(안드로이드 구글)에서만 씁니다 — 나머지는 배지 안에서 바로 움직입니다.
   */
  badgeSprite?: { sheet: SpriteSheet };
}

export interface MapCircleItem {
  id: string;
  center: LatLng;
  radiusM: number;
  fillColor: string;
  strokeColor: string;
}

export interface MapPolylineItem {
  id: string;
  coordinates: LatLng[];
  color: string;
  width?: number;
}

/** 화면에 보이는 영역 (위도·경도 범위) */
export interface MapArea {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** 지도 위를 덮는 UI(바텀시트 등) 만큼 안쪽 여백 */
export interface MapPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface MapImplHandle {
  moveTo: (coordinate: LatLng, zoomDelta?: number) => void;
  fitTo: (coordinates: LatLng[]) => void;
  /** 확대 정도는 그대로 두고 가운데만 옮깁니다 (내 위치 따라가기) */
  panTo: (coordinate: LatLng) => void;
  /** 지도 화면 위 자리(dp, 지도 왼쪽 위 기준) → 좌표. 지도가 준비 안 됐으면 null (길게 눌러 안심존 등록) */
  unproject: (point: { x: number; y: number }) => Promise<LatLng | null>;
}

/** 지도 구현(Google/네이버)이 공통으로 받는 값 */
export interface MapImplProps {
  initialCenter: LatLng;
  markers?: MapMarkerItem[];
  circles?: MapCircleItem[];
  polylines?: MapPolylineItem[];
  padding?: MapPadding;
  /** 빈 곳 누름. point = 누른 자리(지도 기준 dp, unproject 로 좌표로 바꿈). 모르면 없음 */
  onPress?: (point?: { x: number; y: number }) => void;
  /** false = 움직일 수 없는 미리보기 지도 */
  interactive?: boolean;
  /** 지도 이동이 끝났을 때 화면 중앙 좌표 (핀 고정형 장소 선택) */
  onCenterChange?: (center: LatLng) => void;
  /** 사용자가 손으로 지도를 움직였을 때 (끌기·확대 등). 내 위치 따라가기를 멈출 때 씁니다 */
  onUserGesture?: () => void;
  /**
   * 지도 움직임이 끝났을 때 화면에 보이는 위도 범위(도). 확대 정도를 알려 줍니다.
   * 겹친 친구 마커를 묶을 때 씁니다 (대표 리포트 78)
   */
  onVisibleDelta?: (latitudeDelta: number) => void;
  /** 지도 움직임이 끝났을 때 화면에 보이는 영역. 그 안의 병원을 불러올 때 씁니다 */
  onVisibleArea?: (area: MapArea) => void;
  /** 처음 확대 정도 (위도 범위). 작을수록 확대 */
  initialDelta: number;
  mapType: Preferences['mapType'];
  /** 어두운 지도 (설정 > 지도 스타일) */
  nightMode: boolean;
  /** 실시간 도로 상황 (설정 > 지도). 각 지도에 들어 있는 교통 정보를 그대로 씁니다 */
  traffic?: boolean;
  /** 3D: 지도를 비스듬히 기울여 건물을 입체로 봅니다 (설정 > 지도 3D/2D) */
  tilted?: boolean;
  style?: StyleProp<ViewStyle>;
}
