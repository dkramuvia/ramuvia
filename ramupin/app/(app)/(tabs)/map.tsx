import { Ionicons } from '@expo/vector-icons';
import * as Battery from 'expo-battery';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Dimensions, Image, Linking, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import * as Haptics from 'expo-haptics';

import { AppText, Avatar, Popup, SheetScrollView, SnapSheet, type SnapSheetHandle } from '@/components/ui';
import { FriendRow } from '@/features/friends/FriendRow';
import { useHospitals, type Hospital } from '@/features/hospitals/useHospitals';
import { useFriendRequests, useFriends } from '@/features/friends/queries';
import { isHideModeActive } from '@/features/location/hideScope';
import { gpsSignal, type GpsSignal } from '@/features/location/signal';
import { getActivity } from '../../../modules/ramupin-gps';
import { stayedSince } from '@/features/location/backgroundTask';
import { recentMovement } from '@/features/location/movementState';
import { useEngineStatus } from '@/features/location/engine';
import { useAreaName } from '@/features/location/useAreaName';
import { useLocationUpload } from '@/features/location/useLocationUpload';
import { useMyLocation } from '@/features/location/useMyLocation';
import { AppMapView, useMapProvider, type AppMapViewHandle, type MapCircleItem, type MapMarkerItem } from '@/features/map/AppMapView';
import { BADGE_BOTTOM_GAP, BadgeMarker, badgeAnchor } from '@/features/map/BadgeMarker';
import { centerOf, clusterByDistance, overlapDistanceM, spreadM } from '@/features/map/cluster';
import { StreetViewWeb } from '@/features/map/StreetViewWeb';
import { PIN, personPin } from '@/features/map/PinMarker';
import { badgeSprite } from '@/features/map/spriteClock';
import { SPRITES } from '@/features/map/sprites';
import { statusText, type MovementStatus } from '@/features/map/statusText';
import { TrackingPrompt } from '@/features/location/TrackingPrompt';
import { ActiveSosBanner } from '@/features/sos/ActiveSosBanner';
import { MessageEnvelopeButton } from '@/features/alerts/MessageEnvelopeButton';
import { WeatherBadge } from '@/features/weather/WeatherBadge';
import { useWeather } from '@/features/weather/useWeather';
import { AdBanner } from '@/features/ads/AdBanner';
import { PLAN_NAMES } from '@/features/policy/policies';
import { usePlan } from '@/features/policy/usePlan';
import { useAuthStore } from '@/stores/authStore';
import { usePreferencesStore } from '@/stores/preferencesStore';
import { layout, makeMapStyles, makeStyles, radius, useColors, useMapIsDark, useMapOverlay, useThemeName, type Palette } from '@/theme';
import type { MapArea } from '@/features/map/types';
import type { Friend, LatLng } from '@/types/models';
import { showToast } from '@/utils/toast';
import { useWatchFriends } from '@/features/location/useWatchFriends';
import { useGlide } from '@/features/map/useGlide';
import { useViewers } from '@/features/location/viewers';
import { useGeofences, useHideMode, useSaveHideMode } from '@/features/settings/queries';
import { describePlace } from '@/features/location/address';
import { useLongHold } from '@/features/map/useLongHold';
import { useAlertStore } from '@/features/alerts/alertStore';

// 위치를 받기 전 첫 화면 중심 (강남역)
const FALLBACK_CENTER: LatLng = { latitude: 37.4979, longitude: 127.0276 };

const SHEET_HEIGHT = 370;
/** 시트 맨 위 '친구 (N)' 줄 높이 */
const SHEET_HEADER_HEIGHT = 36;
/**
 * 손잡이 높이 (SnapSheet compactHandle: 위아래 6 + 막대 4).
 * 12-15 대표 피그마: 손잡이를 시트 위에 얹은 탭(21, 뒤가 비침)으로 두니 광고와 메뉴 사이가 넓어 보였고,
 * '최근 사진' 처럼 막대가 시트 안으로 들어오게 해 달라고 하셨습니다. 광고는 시트 윗변에 바로 붙습니다
 */
const SHEET_HANDLE_HEIGHT = 16;
// 내렸을 때 높이: 손잡이 + '친구 (N)' 줄. 피그마 v3.1 지도 메인(7091:72975)과
// 대표 리포트 3차(슬라이드를 계속 내리면 사라짐): 끝까지 내려도 '친구 (N)' 줄은 메뉴 위에 남깁니다
const SHEET_COLLAPSED = SHEET_HANDLE_HEIGHT + SHEET_HEADER_HEIGHT;
/** 지역명·날씨 줄이 차지하는 높이 (안전 영역 아래). 내 마커가 그 뒤에 숨지 않게 지도 위쪽 여백으로 씁니다 */
const TOP_ROW_HEIGHT = 100;
/** 피그마 v3.1 공용 컨트롤 (11-16): 지도 메인 버튼은 입체(클레이) 아이콘. 순서는 내위치 · 로드뷰 · SOS */
const ICON_SOS = require('../../../assets/icons/map-sos.png');
const ICON_MY_LOCATION = require('../../../assets/icons/map-my-location.png');
const ICON_STREET_VIEW = require('../../../assets/icons/map-street-view.png');
/** 오른쪽 위 내 얼굴(설정 가기) 크기. 12-15 대표 피그마: 지금보다 조금 크게 (예전 60) */
const FACE_SIZE = 72;
/** 내위치·거리뷰 버튼 크기: 얼굴의 반 (12-15 대표 피그마) */
const CLAY_SIZE = FACE_SIZE / 2;
/** 버튼이 작아져도 누르기 쉽게 둘레까지 눌리게 */
const CLAY_HIT_SLOP = 8;
/** 대표 리포트 3차: 지도 한 곳을 이만큼 누르고 있으면 그 자리를 안심존으로 등록할지 묻습니다 */
const HOLD_TO_ADD_ZONE_MS = 3000;
/**
 * 급할 때 SOS (대표 리포트 2차 103): 세 손가락 이상으로 화면을 이 시간 안에 이만큼 두드리면 SOS 화면으로 갑니다.
 * SOS 화면은 보내기 전에 기다리는 시간이 있어 잘못 들어가도 취소할 수 있습니다.
 *
 * 11-24 대표: 두 손가락으로 지도를 확대·축소하기만 해도 SOS 가 떴습니다. 그래서
 * 1. 세 손가락 이상일 때만 셉니다
 * 2. 짧게 톡 두드린 것만 셉니다 — 손가락을 움직이거나(확대·이동) 오래 누르면 세지 않습니다
 */
const SOS_TAP_FINGERS = 3;
const SOS_TAP_COUNT = 5;
const SOS_TAP_WINDOW_MS = 4000;
/** 한 번 두드림으로 보는 최대 시간(손가락이 처음 닿고 모두 떨어질 때까지) */
const SOS_TAP_MAX_MS = 500;
/** 이만큼(px) 넘게 움직이면 두드림이 아니라 확대·이동으로 봅니다 */
const SOS_TAP_MAX_MOVE = 24;
/** 시트 윗변과 내 마커 사이 여유 (마커·배지 높이) */
const SHEET_GAP = 40;
/** 처음 확대 정도 (AppMapView 기본값과 같음). 지도가 범위를 알려 주기 전까지 묶음 계산에 씁니다 */
const INITIAL_DELTA = 0.012;
/** 묶음을 눌렀을 때 사람들이 이보다 떨어져 있으면 확대해서 펼치고, 더 가까우면 목록으로 고르게 합니다 */
const SPREAD_TO_ZOOM_M = 15;

/** 친구를 고르고 이 시간 안에 실시간이 시작되지 않으면 '최근 위치' (위치수집 설계서 13장) */
const LIVE_FALLBACK_MS = 10_000;
/** 친구 목록이 접히는 데 걸리는 시간 (+여유). 접힌 뒤 지도를 다시 옮길 때 */
const SHEET_SETTLE_MS = 450;
/** 고르지 않은 친구는 오차가 이보다 클 때만 정확도 원을 그립니다 */
const FRIEND_CIRCLE_MIN_M = 100;
/** 친구 정확도 원 크기 범위 (m). 너무 작으면 안 보이고 너무 크면 화면을 덮습니다 */
const FRIEND_CIRCLE_CLAMP = [20, 2000] as const;

const signalColors = (colors: Palette): Record<GpsSignal, { fill: string; stroke: string; icon: string }> => ({
  good: { fill: 'rgba(0,149,255,0.12)', stroke: 'rgba(0,149,255,0.5)', icon: colors.battery },
  fair: { fill: 'rgba(253,184,18,0.15)', stroke: 'rgba(253,184,18,0.6)', icon: '#FDB812' },
  poor: { fill: 'rgba(255,30,0,0.10)', stroke: 'rgba(255,30,0,0.45)', icon: colors.danger },
});

/** 피그마: 지도 메인 (283:17631 알림 / 283:18094 친구 리스트 / 283:17676 이동 중) */
export default function MapScreen() {
  const styles = useStyles();
  const colors = useColors();
  // 지도 위에 얹는 것들은 앱 화면 색이 아니라 지도 밝기를 따라갑니다.
  // 앱만 다크로 두면 밝은 지도 위에 흰 글자가 되어 지역명·날씨·버튼이 사라집니다
  const overlayStyles = useOverlayStyles();
  const overlay = useMapOverlay();
  // 화면 대부분이 지도라, 맨 위 시계·배터리 색도 앱 화면 색이 아니라 지도 밝기를 따라갑니다
  const mapIsDark = useMapIsDark();
  const appIsDark = useThemeName() === 'dark';
  const showTraffic = usePreferencesStore((s) => s.showTraffic);
  const fitAllFriends = usePreferencesStore((s) => s.fitAllFriends);
  const showHospitals = usePreferencesStore((s) => s.showHospitals);
  const focused = useIsFocused();
  const { t } = useTranslation();
  const me = useAuthStore((s) => s.user);
  const mapRef = useRef<AppMapViewHandle>(null);
  const insets = useSafeAreaInsets();
  // 지도 위에 떠 있는 아래 메뉴 높이 (탭 _layout)
  const navHeight = layout.tabBarHeight + insets.bottom;
  // 시트를 올렸는지 (0 = 접힘). 지도 아래 여백을 시트 높이에 맞춥니다 — 내 마커가 시트 뒤에 숨었습니다 (대표 리포트 79)
  const [sheetIndex, setSheetIndex] = useState(0);
  // 탭을 떠나면 시트를 다시 그리므로(아래 focused) 접힌 상태로 맞춥니다
  useEffect(() => {
    if (!focused) setSheetIndex(0);
  }, [focused]);
  /**
   * 지도에서 **활성화된 사람** (처음엔 나). 누르면 그 사람이 파란 테두리로 바뀌고 맨 위로 올라옵니다 —
   * 핀·배지가 겹쳐 있을 때 아래 사람을 눌러 꺼내 볼 수 있게. 활성화된 친구를 한 번 더 누르면 동선 화면으로 갑니다.
   */
  const [activeId, setActiveId] = useState<string>('me');
  /**
   * 내 위치 따라가기 (대표 리포트 1). 켜져 있으면 내가 움직일 때 지도가 따라옵니다 (확대 정도는 그대로).
   * 손으로 지도를 움직이거나 친구를 활성화하면 꺼지고, 나의 위치 버튼으로 다시 켭니다
   */
  const [following, setFollowing] = useState(true);
  /** 친구를 눌러 지도가 그 친구를 따라가는 중이면 그 친구와 마지막으로 옮겨 간 위치 (아래 followFriend 효과) */
  const followFriend = useRef<{ id: string; latitude: number; longitude: number } | null>(null);
  /** '한 번에 모든 친구 보기': 지도 탭이 보이면 한 번 맞출 차례인지 (아래 fitPending 효과) */
  const fitPending = useRef(true);
  const [fitRequest, setFitRequest] = useState(0);
  const fitAllRef = useRef(fitAllFriends);
  // People 탭에서 친구를 보여 달라고 온 요청 (아래 focus 효과 설명)
  const { focus, at: focusAt } = useLocalSearchParams<{ focus?: string; at?: string }>();
  /**
   * 로드뷰 고르기 (피그마 v3.3): 로드뷰 버튼을 누르면 켜지고, 그동안 지도에서 누른 곳의 로드뷰를 엽니다.
   * 로드뷰에서 뒤로 오면 그대로 켜져 있어 다른 곳을 또 누를 수 있고, 버튼을 다시 누르면 꺼집니다
   */
  const [roadviewPick, setRoadviewPick] = useState(false);
  // 세 손가락 두드림 SOS: 두드린 시각들과, 지금 닿아 있는 손가락 묶음(처음 닿은 시각·위치, 세 손가락이 됐는지, 움직였는지)
  const sosTaps = useRef<number[]>([]);
  const sosTouch = useRef<{ startedAt: number; points: Map<string, { x: number; y: number }>; fingers: number; moved: boolean } | null>(null);
  const sheetRef = useRef<SnapSheetHandle>(null);
  // 화면에 보이는 위도 범위. 겹친 친구를 묶는 데 씁니다 (대표 리포트 78)
  const [visibleDelta, setVisibleDelta] = useState(INITIAL_DELTA);
  // 거의 같은 자리라 확대해도 안 갈라지는 묶음을 눌렀을 때 고를 사람들
  const [clusterPick, setClusterPick] = useState<Friend[] | null>(null);
  // 화면에 보이는 영역. 그 안의 병원을 불러옵니다 (설정 > 지도 > 병원)
  const [visibleArea, setVisibleArea] = useState<MapArea | null>(null);
  const [hospitalPick, setHospitalPick] = useState<Hospital | null>(null);

  const { permission, location } = useMyLocation();
  const { can, minPlanFor, limit } = usePlan();
  const { data: places = [] } = useGeofences();
  // 길게 눌러 고른 자리 → 안심존 등록 확인 팝업
  const [holdPick, setHoldPick] = useState<{ center: LatLng; address: string } | null>(null);
  /**
   * 12-07 대표: 친구를 눌러 여정으로 갔다가 돌아오면 '이곳을 안심존으로 등록할까요?' 가 떴습니다.
   * 마커를 누르고 다른 화면으로 넘어가면 손가락을 뗀 소식이 지도에 오지 않아 3초 타이머가 그대로 돌았습니다.
   * 그래서 지도 탭이 가려지거나 마커를 누르거나 지도를 끌면 길게 누름을 취소하고, 가려진 동안에는 띄우지 않습니다
   */
  const focusedRef = useRef(focused);
  /**
   * 12-09 대표: 친구 경보를 열었더니 '이곳을 안심존으로 등록할까요?' 가 친구 위치(가산동)로 떴습니다.
   * 지도를 누르고 있는 사이 경보 창(모달)이 뜨면 손을 뗀 소식이 지도에 오지 않아 3초 타이머가 그대로 돌았습니다.
   * 경보 창이 떠 있거나 앱이 앞에 있지 않으면 길게 누름으로 보지 않습니다
   */
  const holdBlocked = () => !focusedRef.current || useAlertStore.getState().popup !== null || AppState.currentState !== 'active';
  const { cancel: cancelHold, handlers: holdHandlers } = useLongHold(HOLD_TO_ADD_ZONE_MS, (point) => {
    if (holdBlocked()) return;
    void (async () => {
      const center = await mapRef.current?.unproject(point);
      if (!center || holdBlocked()) return;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
      setHoldPick({ center, address: '' });
      const place = await describePlace(center).catch(() => null);
      if (place?.address) setHoldPick((cur) => (cur && cur.center === center ? { center, address: place.address } : cur));
    })();
  });
  useEffect(() => {
    focusedRef.current = focused;
    if (focused) return;
    cancelHold();
    setHoldPick(null);
  }, [focused, cancelHold]);
  // 경보 창이 뜨거나 앱이 뒤로 가면 누르던 것을 버립니다
  const alertPopupOpen = useAlertStore((s) => s.popup !== null);
  useEffect(() => {
    if (!alertPopupOpen) return;
    cancelHold();
    setHoldPick(null);
  }, [alertPopupOpen, cancelHold]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') cancelHold();
    });
    return () => sub.remove();
  }, [cancelHold]);
  const addZoneHere = () => {
    const pick = holdPick;
    setHoldPick(null);
    if (!pick) return;
    const placeLimit = limit('placeLimit');
    if (placeLimit > 0 && places.length >= placeLimit) {
      showToast(t('geofence.limitReachedUpgrade', { limit: placeLimit }));
      return;
    }
    router.push({ pathname: '/settings/geofences/edit', params: { lat: String(pick.center.latitude), lng: String(pick.center.longitude) } });
  };
  useLocationUpload(location);
  // 기기 배터리 (-1 = 알 수 없음 → 프로필 값 사용)
  const watchedBattery = Battery.useBatteryLevel();
  // 앱이 뒤에 있는 동안 바뀐 잔량은 이벤트가 안 와서, 돌아오면 직접 다시 읽습니다 (12-19 내 마커 91% · 실제 33%, codex P4)
  // 다시 읽은 값은 그 뒤 이벤트 값이 바뀌기 전까지만 씁니다 (seenWatched = 읽을 때의 이벤트 값)
  const [resumed, setResumed] = useState<{ level: number; seenWatched: number } | null>(null);
  const watchedRef = useRef(watchedBattery);
  useEffect(() => {
    watchedRef.current = watchedBattery;
  }, [watchedBattery]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void Battery.getBatteryLevelAsync()
        .then((level) => setResumed({ level, seenWatched: watchedRef.current }))
        .catch(() => undefined);
    });
    return () => sub.remove();
  }, []);
  const deviceBattery = resumed && resumed.seenWatched === watchedBattery ? resumed.level : watchedBattery;
  const myBattery = deviceBattery >= 0 ? Math.round(deviceBattery * 100) : me?.batteryLevel;
  const areaName = useAreaName(location);
  // 지역명 아래 현재 날씨 (피그마 2026-09-28). 못 가져오면 그리지 않습니다
  const { data: weather } = useWeather(location);
  const { data: friends = [] } = useFriends();
  /**
   * 지도가 떠 있는 동안 **친구 전체** 폰이 실시간(LIVE)으로 보냅니다. 닫거나 앱을 내리면 바로 멈춥니다.
   * 12-09 에 '고른 친구 한 명만' 으로 바꿨더니, 친구를 누르지 않고 지도만 보면 이동 중인 친구가
   * 새로고침 때만 한꺼번에 움직였습니다 (12-25 대표 시험: 15:26·15:30 두 번만 갱신, 그 사이 4분 멈춤). 예전처럼 되돌립니다.
   * 지도를 열 때 위치를 새로 받는 것(12-24 대표 결정 '전체 내 친구 갱신')도 이 실시간 요청이 같이 합니다
   */
  const friendIds = useMemo(() => friends.map((f) => f.id), [friends]);
  useWatchFriends(focused ? friendIds : NO_IDS);
  const { data: requests } = useFriendRequests();
  const hasNewRequests = (requests?.received.length ?? 0) > 0;
  // 숨기기 모드가 켜져 있으면 지도 위에 띠로 알립니다 (대표 리포트 90)
  const { data: hideMode } = useHideMode();
  const saveHideMode = useSaveHideMode();
  const hiding = isHideModeActive(hideMode);
  // 지금 내 위치를 실시간으로 보는 친구 (설계서 20장 Q4, 12-10 대표 결정 '보는 중 표시')
  const viewerIds = useViewers();
  const viewerNames = viewerIds.map((id) => friends.find((f) => f.id === id)?.nickname).filter((n): n is string => !!n);
  const watchedBy =
    viewerNames.length === 0
      ? null
      : viewerNames.length === 1
        ? t('map.watchedByOne', { name: viewerNames[0] })
        : t('map.watchedByMany', { name: viewerNames[0], count: viewerNames.length - 1 });

  // 지도를 보는 동안 화면이 꺼지지 않게 합니다 (대표 리포트 2). 다른 탭으로 가면 풉니다
  useEffect(() => {
    if (!focused) return;
    activateKeepAwakeAsync('map').catch(() => undefined);
    return () => {
      void deactivateKeepAwake('map').catch(() => undefined);
    };
  }, [focused]);

  // 첫 위치를 받으면 한 번 내 위치로 이동하고 (initialCenter 는 처음 그릴 때만 적용됨),
  // 그 뒤로는 따라가기가 켜져 있는 동안 가운데만 옮깁니다
  const centeredOnce = useRef(false);
  useEffect(() => {
    if (!location) return;
    if (!centeredOnce.current) {
      centeredOnce.current = true;
      mapRef.current?.moveTo(location);
      return;
    }
    if (following && activeId === 'me') mapRef.current?.panTo(location);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location?.latitude, location?.longitude]);

  // 앱으로 돌아오면 다시 나를 따라갑니다 (11-30: 다시 켜도 '내 위치' 를 눌러야 내가 보였음).
  // 닫혀 있는 동안 멀리 이동했을 수 있어 지금 있는 곳을 바로 보여 줍니다. 새 위치가 오면 위 효과가 이어서 따라갑니다
  const latestLocation = useRef(location);
  latestLocation.current = location;
  // 친구를 보여 달라고 한 마지막 시각 (친구 누름·People 에서 넘어온 focus)
  const friendFocusAt = useRef(0);
  useEffect(() => {
    // 뒤로 간 시각. 0 이면 뒤로 가지 않았던 것 (알림창 내림 같은 잠깐의 비활성은 되돌리지 않습니다)
    let backgroundedAt = 0;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') backgroundedAt = Date.now();
      if (state !== 'active' || !backgroundedAt) return;
      const since = backgroundedAt;
      backgroundedAt = 0;
      // 뒤에 있는 동안 친구를 보여 달라고 했으면 나로 되돌리지 않습니다 (12-04 이동수신 보고서 문제 4)
      if (friendFocusAt.current > since) return;
      setActiveId('me');
      // '한 번에 모든 친구 보기' 를 켰으면 앱을 다시 열 때도 모두 보이게 맞춥니다 (12-15 대표 피그마, 아래 fitPending)
      if (fitAllRef.current) {
        fitPending.current = true;
        setFitRequest((n) => n + 1);
        return;
      }
      setFollowing(true);
      if (latestLocation.current) mapRef.current?.moveTo(latestLocation.current);
    });
    return () => sub.remove();
  }, []);

  // 친구를 활성화하면 그 친구를 보는 중이라 따라가기를 멈춥니다
  useEffect(() => {
    if (activeId !== 'me') setFollowing(false);
    // 다른 사람을 고르면 앞서 고른 친구 따라가기(followFriend)는 끝납니다
    if (followFriend.current && followFriend.current.id !== activeId) followFriend.current = null;
  }, [activeId]);

  /**
   * 설정 > 지도 "한 번에 모든 친구 보기" (지도를 열면 모두가 보이도록 자동으로 축소).
   * 12-15 대표 피그마 '여기 설정을 해도 변화가 없음': 예전에는 앱을 켠 뒤 딱 한 번만 맞춰서, 설정에서 켜고 지도로 돌아와도
   * (그때 지도는 설정 화면 뒤에 가려져 있어 맞춤이 보이지 않거나 무시됨) 아무 변화가 없었습니다.
   * 이제 지도 탭이 보일 때마다(다른 화면에서 돌아올 때·앱으로 돌아올 때) 한 번씩, 나와 친구들이 다 들어오게 맞춥니다.
   * 친구를 눌러 보고 있거나 People 에서 친구를 보여 달라고 왔으면(focus) 그 친구가 먼저입니다
   */
  useEffect(() => {
    fitAllRef.current = fitAllFriends;
  }, [fitAllFriends]);
  useEffect(() => {
    if (!focused) {
      fitPending.current = true;
      return;
    }
    if (!fitPending.current) return;
    // 꺼져 있거나 친구를 보고 있으면(보여 달라고 왔으면) 이번에는 맞추지 않습니다
    if (!fitAllFriends || focus || activeId !== 'me') {
      fitPending.current = false;
      return;
    }
    // 내 위치·친구 위치가 아직 없으면 올 때까지 기다립니다
    if (!location) return;
    const others = friends.flatMap((f) => (f.location ? [{ latitude: f.location.latitude, longitude: f.location.longitude }] : []));
    if (others.length === 0) return;
    fitPending.current = false;
    // 다 보이게 맞춘 화면을 따라가기가 곧바로 내 위치로 되돌리지 않게 합니다
    setFollowing(false);
    mapRef.current?.fitTo([location, ...others]);
  }, [fitAllFriends, friends, location, focused, focus, activeId, fitRequest]);

  const signal = gpsSignal(location?.accuracy ?? null);
  // 거리뷰(로드뷰)는 네이버에만 있습니다. 구글·Mapbox 지도일 때는 버튼을 숨깁니다 (대표님 10-12)
  const streetView = useMapProvider(location ?? FALLBACK_CENTER) === 'naver';
  // 로드뷰는 활성화된 사람 자리에서 엽니다. 친구를 눌러 두었으면 그 친구 위치 (대표 리포트 5)
  const activeFriend = activeId === 'me' ? undefined : friends.find((f) => f.id === activeId);

  /**
   * 친구를 고른 뒤 10초 안에 실시간(LIVE)이 시작되지 않으면 '최근 위치 · ' 로 알립니다 (설계서 13장).
   * 폰이 꺼졌거나 푸시가 막혔을 때, 실시간인 줄 알고 오래된 자리를 보지 않게 합니다
   */
  const [liveWaitOver, setLiveWaitOver] = useState(false);
  useEffect(() => {
    setLiveWaitOver(false);
    if (activeId === 'me' || !focused) return;
    const timer = setTimeout(() => setLiveWaitOver(true), LIVE_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [activeId, focused]);
  const activeRecentOnly = !!activeFriend && liveWaitOver && !activeFriend.live;

  // 고른 친구 핀은 새 위치로 1초 동안 미끄러지고, 실시간 중이면 다음 위치까지 진행 방향으로 앞서 그립니다 (설계서 13장)
  const activeGlide = useGlide(activeFriend?.location, {
    enabled: focused,
    predict: !!activeFriend?.live,
    speedMps: activeFriend?.speedKmh != null ? activeFriend.speedKmh / 3.6 : null,
    heading: activeFriend?.heading,
    measuredAt: activeFriend?.location?.updatedAt,
    resetKey: activeFriend?.id,
  });

  /**
   * 친구를 지도에서 보여 줍니다 (10-30 대표님 확정: 친구를 누르면 지도에 그 친구 위치,
   * 네이버 지도면 그 자리 로드뷰). 시트는 접어 지도가 보이게 합니다
   */
  const focusFriend = (friend: Friend) => {
    setClusterPick(null);
    if (!friend.location) {
      showToast(t('map.noFriendLocation', { name: friend.nickname }));
      return;
    }
    setActiveId(friend.id);
    // 첫 위치가 늦게 오면 '처음 한 번 내 위치로' 가 친구 화면을 덮었습니다 (12-04 이동수신 보고서 문제 4)
    centeredOnce.current = true;
    friendFocusAt.current = Date.now();
    mapRef.current?.moveTo(friend.location, 0.006);
    // 목록이 펼쳐져 있었으면 접히면서 지도 여백이 바뀌어, 구글 지도가 가던 이동을 중간에 멈춥니다
    // (12-24 노트20: 먼 친구를 눌러도 반쯤 가다 서서 세 번 눌러야 도착). 다 접힌 뒤 한 번 더 옮깁니다
    if (sheetIndex !== 0) {
      const target = friend.location;
      setTimeout(() => mapRef.current?.moveTo(target, 0.006), SHEET_SETTLE_MS);
    }
    sheetRef.current?.snapToIndex(0);
    followFriend.current = { id: friend.id, latitude: friend.location.latitude, longitude: friend.location.longitude };
  };

  /**
   * 12-15 대표 피그마 '친구 위치를 누를 때 친구 위치로 안 가는 경우가 있음' (12-24 에 목록이 접히는 경우는 고침).
   * 남은 경우: 친구를 누르면 서버에 있던 마지막 위치로 가는데, 곧 실시간(LIVE) 첫 위치가 오면 핀만 멀리 옮겨 가고
   * 지도는 예전 자리에 남아 친구가 화면 밖에 있었습니다. 고른 친구의 위치가 새로 오면 지도도 따라갑니다
   * (내 위치 따라가기와 같음). 손으로 지도를 움직이거나 다른 사람을 고르면 멈춥니다
   */
  useEffect(() => {
    const follow = followFriend.current;
    const loc = activeFriend?.location;
    if (!follow || !loc || activeFriend.id !== follow.id) return;
    if (loc.latitude === follow.latitude && loc.longitude === follow.longitude) return;
    followFriend.current = { id: follow.id, latitude: loc.latitude, longitude: loc.longitude };
    mapRef.current?.panTo(loc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeFriend?.id, activeFriend?.location?.latitude, activeFriend?.location?.longitude]);

  /**
   * People 탭에서 친구를 누르면 /map?focus=친구id&at=누른시각 으로 옵니다.
   * 12-04 이동수신 보고서 문제 4: 친구를 눌렀는데 내 위치(오산)가 보였습니다.
   * 1. 지도 탭이 아직 안 보일 때(People 에서 넘어오는 중) 카메라를 옮기면 무시될 수 있고, setParams 도 보이는 화면(People)에 걸리면
   *    focus 가 지워지지 않아 같은 친구를 다시 눌러도 아무 일이 없습니다 → 지도 탭이 보인 뒤에 처리합니다
   * 2. at 이 바뀌면 같은 친구를 또 눌러도 다시 보여 줍니다
   */
  useEffect(() => {
    if (!focus) return;
    // 아직 못 보여 줬어도 요청은 받은 것 (앱으로 돌아올 때 나로 되돌리지 않게)
    friendFocusAt.current = Date.now();
    if (!focused) return;
    const friend = friends.find((f) => f.id === focus);
    // 친구 목록을 아직 못 받았으면 받은 뒤에 다시 봅니다
    if (!friend) return;
    router.setParams({ focus: undefined, at: undefined });
    focusFriend(friend);
    // 12-15 대표 피그마(친구로 안 가는 경우): People 에서 막 넘어와 지도가 다시 보이는 중이면 첫 이동이 무시될 때가 있어,
    // 화면이 자리 잡은 뒤 한 번 더 옮깁니다. 그 사이 손으로 움직였거나 다른 사람을 골랐으면 하지 않습니다
    setTimeout(() => {
      const follow = followFriend.current;
      if (follow?.id === friend.id) mapRef.current?.moveTo({ latitude: follow.latitude, longitude: follow.longitude }, 0.006);
    }, SHEET_SETTLE_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, focusAt, friends, focused]);

  // 로드뷰 미리보기는 친구를 고른 순간의 자리로 엽니다. 친구가 움직일 때마다 다시 불러오지 않게
  const previewAt = useMemo(
    () => (activeFriend?.location ? { latitude: activeFriend.location.latitude, longitude: activeFriend.location.longitude } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeId, !!activeFriend?.location],
  );

  // 내가 지금 자리에 언제부터 있었는지. 수집이 기기에 적어 둔 값이라 서버를 거치지 않습니다
  const [myStayedSince, setMyStayedSince] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const read = () => void stayedSince().then((v) => alive && setMyStayedSince(v));
    read();
    // 머문 시간은 분 단위로 보여 주므로 1분마다 다시 읽으면 충분합니다
    const timer = setInterval(read, 60_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  // 내 상태는 활동 인식을 먼저 봅니다. 실내에서는 속도가 튀어 "이동중" 이 잘못 뜹니다
  // 새 엔진이 돌고 있으면 엔진 상태가 내 상태입니다. 예전 활동 인식은 12-15 에 구독을 껐기 때문에 마지막 값('정지')이 남아,
  // 12-19 주행 시험에서 운전 중인 내 마커가 '머무는 중' 으로 굳어 있었습니다 (codex P3·P4)
  const myEngine = useEngineStatus();
  const engineOn = !!myEngine?.enabled && !myEngine.paused && myEngine.state !== 'OFF';
  const status = engineOn
    ? statusText({
        moving: myEngine.state === 'MOVING' || myEngine.state === 'STOP_CHECK',
        motionState: myEngine.motion,
        speedKmh: myEngine.state === 'MOVING' && myEngine.lastFix?.spd != null ? myEngine.lastFix.spd * 3.6 : location?.speedKmh,
        stayedSince: myEngine.state === 'STATIONARY' && myEngine.stationarySince ? new Date(myEngine.stationarySince).toISOString() : myStayedSince,
      })
    : statusText({ activity: getActivity()?.type, speedKmh: location?.speedKmh, stayedSince: myStayedSince, moving: recentMovement() });
  /**
   * 내용이 같으면 **같은 객체**로 유지합니다.
   *
   * 마커 목록은 이 값이 바뀔 때만 다시 만듭니다. 매번 새 객체를 주면 화면을 그릴 때마다
   * 마커가 새로 만들어지고, 안드로이드 지도는 그때마다 마커를 그림으로 다시 구워
   * 지도가 버벅입니다.
   */
  const myStatus = useMemo<MovementStatus | null>(
    // 숨기기 모드면 이동 그림 대신 유령 (대표 리포트 2차 112). 친구에게는 어차피 내 위치가 안 갑니다
    () => (hiding ? { text: t('map.hiding'), kind: 'hidden' } : status),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [status?.text, status?.kind, hiding, t],
  );

  const markers = useMemo<MapMarkerItem[]>(() => {
    const items: MapMarkerItem[] = [];
    /**
     * 사람 한 명 = 핀 + 핀 위 배지 (피그마 `Component 20` · 지도 메인 548·550, 2026-10-07).
     * 핀은 캐릭터 그림이거나 이름 핀(PinMarker.tsx), 배지는 글자라 뷰로 따로 겁니다.
     */
    const 사람 = (p: {
      id: string;
      coordinate: LatLng;
      name: string;
      avatarUrl?: string;
      isMe?: boolean;
      status: ReturnType<typeof statusText>;
      battery?: number | null;
      /** 이미 활성화된 사람을 다시 눌렀을 때 */
      onOpen?: () => void;
    }) => {
      const 활성 = activeId === p.id;
      // 겹칠 때 위에 오는 순서: 활성화된 사람 > 나 > 친구. 핀 < 배지 < 배지 속 그림 (GoogleMapImpl 이 +1)
      const 높이 = 활성 ? 30 : p.isMe ? 10 : 1;
      const onPress = () => {
        cancelHold();
        if (활성) p.onOpen?.();
        else setActiveId(p.id);
      };
      // 배지·이름 핀 색: 다크(지도든 앱이든)면 모두 검정, 라이트면 모두 흰색 (대표님 10-12).
      // 예전에는 라이트에서도 활성화된 사람만 흰색이고 나머지는 검정이었습니다
      const 색 = mapIsDark || appIsDark ? 'dark' : 'light';
      // 내 핀은 조금 크게 (피그마 v3.3). 배지는 핀 높이에 맞춰 띄웁니다
      const { pinHeight, ...핀 } = personPin({ name: p.name, avatarUrl: p.avatarUrl, active: 활성, tone: 색, large: p.isMe });
      // 활성화된 사람 발밑에 레이더 파동 (피그마 지도 메인 550, 114dp 동심원). 핀 꼬리 끝이 가운데
      if (활성) {
        // id 를 사람마다 바꾸지 않습니다. 활성화한 사람이 바뀌어도 마커를 떼었다 붙이지 않고 자리만 옮깁니다 (대표 리포트 4)
        items.push({ id: 'radar', coordinate: p.coordinate, zIndex: 0, children: null, sprite: { sheet: SPRITES.radar.lg, offset: { x: 0, y: 0 } } });
      }
      items.push({ id: p.id, coordinate: p.coordinate, zIndex: 높이, onPress, ...핀 });
      if (!p.status) return;
      const 그림 = badgeSprite(p.status.kind, p.id);
      items.push({
        id: `${p.id}:badge`,
        coordinate: p.coordinate,
        zIndex: 높이 + 1,
        // 핀 꼭대기 위 12dp 에 배지 바닥 (anchor 는 재기 전 짐작값)
        anchor: badgeAnchor(pinHeight - PIN.height),
        lift: BADGE_BOTTOM_GAP + pinHeight - PIN.height,
        // 이 값이 바뀔 때만 배지를 다시 굽습니다 (TrackedMarker 설명 참고)
        trackKey: `${p.status.kind}|${p.status.text}|${p.battery ?? ''}|${색}`,
        children: <BadgeMarker status={p.status} battery={p.battery} tone={색} who={p.id} />,
        // 걷기·자전거·자동차는 피그마의 움직이는 그림 (spriteClock.ts)
        badgeSprite: 그림 ? { sheet: 그림 } : undefined,
        onPress,
      });
    };

    const 친구 = (f: Friend, coordinate: LatLng) =>
      사람({
        id: f.id,
        coordinate,
        name: f.nickname,
        avatarUrl: f.avatarUrl,
        // 친구 배지는 이동 속도·머문 시간만 (피그마: 검은 배지).
        // 30분 넘게 지난 위치는 주황 '위치 오래됨 · N시간 전' (12-04 이동수신 보고서 문제 6)
        // 새 엔진이면 서버가 정한 연락 상태(contactState)·이동 수단(motionState)으로 (설계서 11장)
        status: statusText({
          speedKmh: f.speedKmh,
          stayedSince: f.stayedSince,
          moving: f.moving,
          updatedAt: f.location?.updatedAt,
          contactState: f.contactState,
          lastContactAt: f.lastContactAt,
          motionState: f.motionState,
          battery: f.batteryLevel,
          live: f.id === activeId && !!f.live,
          recentOnly: f.id === activeId && activeRecentOnly,
        }),
        // 친구가 배터리 정보를 공유하면 배지에 배터리도 (12-11 대표 에러리포트). 공유하지 않으면 서버가 값을 주지 않습니다.
        // 연락이 끊긴 친구는 배지 문구에 이미 '배터리 N%였음' 이 들어가고, 공유를 끈 친구의 값은 지난 것이라 붙이지 않습니다
        battery: f.contactState === 'no_contact' || f.contactState === 'sharing_off' ? null : f.batteryLevel,
        onOpen: () => router.push(`/journey/${f.id}`),
      });

    /**
     * 겹친 친구는 "3명" 하나로 묶습니다 (대표 리포트 78, 10-30 대표님 확정). 누르면 확대해서 펼치고,
     * 거의 같은 자리라 확대해도 안 갈라지면 목록에서 고릅니다. 활성화된 친구는 묶지 않고 늘 따로 보입니다
     */
    const located = friends.flatMap((f) => (f.location && f.id !== activeId ? [{ friend: f, coordinate: f.location as LatLng }] : []));
    const 겹침 = overlapDistanceM(visibleDelta, Dimensions.get('window').height);
    const 묶음색 = mapIsDark || appIsDark ? 'dark' : 'light';
    for (const group of clusterByDistance(located, 겹침)) {
      if (group.length === 1) {
        친구(group[0].friend, group[0].coordinate);
        continue;
      }
      const coords = group.map((g) => g.coordinate);
      items.push({
        id: `cluster:${group.map((g) => g.friend.id).sort().join(',')}`,
        coordinate: centerOf(coords),
        zIndex: 2,
        trackKey: `${group.length}|${묶음색}`,
        children: <ClusterPin count={group.length} tone={묶음색} label={t('map.clusterCount', { count: group.length })} />,
        onPress: () => {
          cancelHold();
          if (spreadM(coords) > SPREAD_TO_ZOOM_M) {
            setFollowing(false);
            mapRef.current?.fitTo(coords);
          } else {
            setClusterPick(group.map((g) => g.friend));
          }
        },
      });
    }
    const active = friends.find((f) => f.id === activeId);
    if (active?.location) 친구(active, activeGlide ?? active.location);
    if (location && me) {
      사람({
        id: 'me',
        coordinate: location,
        name: me.nickname,
        avatarUrl: me.avatarUrl,
        isMe: true,
        status: myStatus,
        battery: myBattery,
      });
      // 걷는 중이면 핀 오른쪽으로 발자국이 찍혀 나갑니다 (피그마 지도 메인 550: 핀 꼬리 끝에서 +83, +10)
      if (myStatus?.kind === 'walking') {
        items.push({
          id: 'me:footprints',
          coordinate: location,
          zIndex: 9,
          children: null,
          sprite: { sheet: SPRITES.footprints.lg, offset: { x: 83, y: 10 } },
        });
      }
    }
    return items;
  }, [friends, location, me, myStatus, myBattery, activeId, activeGlide, activeRecentOnly, mapIsDark, appIsDark, visibleDelta, t, cancelHold]);

  /**
   * 병원 (11-02 대표님: 전국 모든 병원을 이름과 함께). 확대하면 병원마다 이름 핀,
   * 넓게 보면 서버가 묶어 준 "병원 120곳" — 누르면 그쪽으로 확대합니다. 사람보다 아래에 깔립니다
   */
  const { data: hospitalData } = useHospitals(visibleArea, showHospitals && focused);
  const hospitalMarkers = useMemo<MapMarkerItem[]>(() => {
    if (!showHospitals || !hospitalData) return [];
    const 색 = mapIsDark || appIsDark ? 'dark' : 'light';
    const items: MapMarkerItem[] = hospitalData.hospitals.map((h) => ({
      id: `hospital:${h.id}`,
      coordinate: { latitude: h.latitude, longitude: h.longitude },
      zIndex: 0,
      // 십자 동그라미 아래 끝이 병원 자리
      anchor: { x: 0.5, y: 1 },
      trackKey: `${h.name}|${색}`,
      children: <HospitalPin name={h.name} tone={색} />,
      onPress: () => {
        cancelHold();
        setClusterPick(null);
        setHospitalPick(h);
      },
    }));
    for (const c of hospitalData.clusters) {
      const label = t('map.hospitalCount', { count: c.count });
      items.push({
        id: `hospitals:${c.latitude.toFixed(4)},${c.longitude.toFixed(4)}`,
        coordinate: { latitude: c.latitude, longitude: c.longitude },
        zIndex: 0,
        trackKey: `${c.count}|${색}`,
        children: <HospitalClusterPin label={label} tone={색} />,
        onPress: () => {
          cancelHold();
          setFollowing(false);
          mapRef.current?.moveTo({ latitude: c.latitude, longitude: c.longitude }, Math.max(visibleDelta / 3, 0.004));
        },
      });
    }
    return items;
  }, [showHospitals, hospitalData, mapIsDark, appIsDark, visibleDelta, t, cancelHold]);
  const allMarkers = useMemo(() => (hospitalMarkers.length ? [...hospitalMarkers, ...markers] : markers), [hospitalMarkers, markers]);

  // GPS 감도 원 (WBS 2.6): 오차 반경이 클수록 원이 커짐
  const circles = useMemo<MapCircleItem[]>(() => {
    const items: MapCircleItem[] = [];
    if (location?.accuracy) {
      const c = signalColors(colors)[signal];
      items.push({ id: 'accuracy', center: location, radiusM: location.accuracy, fillColor: c.fill, strokeColor: c.stroke });
    }
    /**
     * 친구 정확도 원 (설계서 13장). 친구마다 다 그리면 지도가 원으로 덮여서
     * 고른 친구와, 오차가 100m 를 넘는 친구(위치가 대략적인 경우)에게만 그립니다
     */
    for (const f of friends) {
      const acc = f.location?.accuracy;
      if (!f.location || acc == null || acc <= 0) continue;
      const active = f.id === activeId;
      if (!active && acc <= FRIEND_CIRCLE_MIN_M) continue;
      const c = signalColors(colors)[gpsSignal(acc)];
      const center = active && activeGlide ? activeGlide : f.location;
      items.push({
        id: `accuracy:${f.id}`,
        center: { latitude: center.latitude, longitude: center.longitude },
        radiusM: Math.min(Math.max(acc, FRIEND_CIRCLE_CLAMP[0]), FRIEND_CIRCLE_CLAMP[1]),
        fillColor: c.fill,
        strokeColor: c.stroke,
      });
    }
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location, signal, friends, activeId, activeGlide]);

  return (
    <View
      style={styles.container}
      // 지도가 터치를 가져가도 부모에는 손가락이 닿은 것이 전해집니다. 응답자를 가져오지 않아 지도 움직임은 그대로입니다
      onTouchStart={(e) => {
        const touches = e.nativeEvent.touches;
        const current = sosTouch.current ?? { startedAt: Date.now(), points: new Map(), fingers: 0, moved: false };
        for (const t of touches) {
          if (!current.points.has(String(t.identifier))) current.points.set(String(t.identifier), { x: t.pageX, y: t.pageY });
        }
        current.fingers = Math.max(current.fingers, touches.length);
        sosTouch.current = current;
      }}
      onTouchMove={(e) => {
        const current = sosTouch.current;
        if (!current || current.moved) return;
        for (const t of e.nativeEvent.touches) {
          const start = current.points.get(String(t.identifier));
          if (start && Math.hypot(t.pageX - start.x, t.pageY - start.y) > SOS_TAP_MAX_MOVE) current.moved = true;
        }
      }}
      onTouchEnd={(e) => {
        if (e.nativeEvent.touches.length > 0) return;
        const current = sosTouch.current;
        sosTouch.current = null;
        if (!current || current.moved || current.fingers < SOS_TAP_FINGERS) return;
        const now = Date.now();
        if (now - current.startedAt > SOS_TAP_MAX_MS) return;
        sosTaps.current = [...sosTaps.current.filter((at) => now - at < SOS_TAP_WINDOW_MS), now];
        if (sosTaps.current.length >= SOS_TAP_COUNT) {
          sosTaps.current = [];
          router.push('/sos');
        }
      }}
      onTouchCancel={() => {
        sosTouch.current = null;
      }}
    >
      {focused ? <StatusBar style={mapIsDark ? 'light' : 'dark'} /> : null}

      <View style={StyleSheet.absoluteFill} {...holdHandlers}>
      <AppMapView
        ref={mapRef}
        initialCenter={location ?? FALLBACK_CENTER}
        markers={allMarkers}
        circles={circles}
        // 빈 곳을 누르면 다시 나를 활성화. 누가 눌렸는지는 지도가 판정합니다 (GoogleMapImpl useMarkerPress)
        onPress={(point) => {
          if (roadviewPick && point) {
            void mapRef.current?.unproject(point).then((at) => {
              if (at) router.push({ pathname: '/street-view', params: { lat: at.latitude, lng: at.longitude } });
            });
            return;
          }
          setActiveId('me');
          setClusterPick(null);
          setHospitalPick(null);
        }}
        onUserGesture={() => {
          setFollowing(false);
          followFriend.current = null;
          cancelHold();
        }}
        onVisibleDelta={setVisibleDelta}
        onVisibleArea={setVisibleArea}
        padding={{
          top: insets.top + TOP_ROW_HEIGHT + (hiding ? 40 : 0) + (watchedBy ? 40 : 0),
          right: 0,
          bottom: (sheetIndex === 0 ? SHEET_COLLAPSED : SHEET_HEIGHT) + SHEET_GAP + navHeight,
          left: 0,
        }}
        traffic={showTraffic}
      />
      </View>

      {/*
        지도 탭이 안 보일 때는 지도 위 버튼·시트를 그리지 않습니다. 갤러리 탭 위로 지도 시트·버튼이 비쳐
        시트가 두 개 겹쳐 보였습니다 (대표 리포트 72)
      */}
      {focused ? (
      <>
      <SafeAreaView edges={['top']} style={styles.overlayTop} pointerEvents="box-none">
        <View style={styles.topRow} pointerEvents="box-none">
          <View style={styles.addressBlock}>
            {/* 피그마는 36(display)인데, 실제 지도 위에서는 도로명과 겹쳐 너무 커 보여 28 로 줄이고
                바탕 지도 글씨와 섞이지 않게 둘레에 바탕색 테두리를 둡니다 (대표님 10-08) */}
            <AppText
              variant="title1"
              color={overlay.text}
              numberOfLines={1}
              // 테두리는 글자와 반대 밝기여야 합니다. 버튼색(pill)은 앱 다크 모드를 따라가서 쓰면 안 됩니다
              style={{ textShadowColor: mapIsDark ? 'rgba(0,0,0,0.7)' : 'rgba(255,255,255,0.9)', textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 6 }}
            >
              {areaName ?? (permission === 'granted' ? t('map.locating') : '')}
            </AppText>
            <WeatherBadge weather={weather} />
            {/* 대표 리포트 2차 102: SOS 는 왼쪽에 크게 따로. 피그마 v3.1 은 빨간 원 대신 입체 SOS 아이콘 */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('map.sos')}
              onPress={() => router.push('/sos')}
              style={({ pressed }) => [styles.sosButton, pressed && styles.pressed]}
            >
              <View pointerEvents="none" style={styles.sosIconWrap}>
                <Image source={ICON_SOS} style={styles.sosIcon} />
              </View>
            </Pressable>
            {/* 읽지 않은 예약 메시지·안심존 알림 (12-11 대표 에러리포트) */}
            <MessageEnvelopeButton />
          </View>
          <View style={styles.topButtons}>
            <Pressable accessibilityLabel={t('map.profile')} onPress={() => router.push('/settings')}>
              {/* 12-11 대표 에러리포트: 내 정보(내 사진)를 크게. 12-15 대표 피그마: 조금 더 크게 (설정에 빨리 들어가게) */}
              <Avatar name={me?.nickname ?? ''} imageUrl={me?.avatarUrl} size={FACE_SIZE} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('map.myLocation')}
              disabled={!location}
              hitSlop={CLAY_HIT_SLOP}
              onPress={() => {
                if (!location) return;
                // 다시 나를 따라갑니다
                setActiveId('me');
                setFollowing(true);
                mapRef.current?.moveTo(location);
              }}
              style={({ pressed }) => [styles.clayButton, !location && styles.disabled, pressed && styles.pressed]}
            >
              <Image source={ICON_MY_LOCATION} style={styles.clayIcon} />
            </Pressable>
            {/* 로드뷰(거리뷰)는 네이버 지도 기능이라 유료 플랜에서만 (WBS 10.5) */}
            {streetView ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('map.streetView')}
              accessibilityState={{ selected: roadviewPick }}
              hitSlop={CLAY_HIT_SLOP}
              onPress={() => {
                if (!can('premiumMap')) {
                  showToast(t('streetView.premiumOnly', { plan: PLAN_NAMES[minPlanFor('premiumMap')] }));
                  return;
                }
                // 예전에는 나(또는 고른 친구) 자리의 로드뷰만 바로 열었습니다. 이제 지도에서 볼 곳을 누릅니다
                if (!roadviewPick) showToast(t('map.streetViewPick'));
                setRoadviewPick(!roadviewPick);
              }}
              style={({ pressed }) => [styles.clayButton, roadviewPick && styles.clayButtonOn, pressed && styles.pressed]}
            >
              <Image source={ICON_STREET_VIEW} style={styles.clayIcon} />
            </Pressable>
            ) : null}
          </View>
        </View>

        {/* 대표 리포트 4차: 보낸 SOS 가 끝나지 않았으면 여기서 바로 '상황 종료' (앱을 다시 켜도 서버 기록으로 나옵니다) */}
        <View style={styles.sosBanner}>
          <ActiveSosBanner />
        </View>

        {hiding ? (
          <View style={overlayStyles.hideBar}>
            <Pressable accessibilityRole="button" onPress={() => router.push('/settings/hide-mode')} hitSlop={6} style={styles.hideBarLabel}>
              <Ionicons name="eye-off-outline" size={16} color={overlay.pillText} />
              <AppText variant="label2Bold" color={overlay.pillText}>
                {t('map.hiding')}
              </AppText>
            </Pressable>
            <AppText variant="label2" color={overlay.pillText}>
              {'\u00B7'}
            </AppText>
            <Pressable
              accessibilityRole="button"
              disabled={saveHideMode.isPending}
              onPress={() => hideMode && saveHideMode.mutate({ ...hideMode, hideAll: false, until: null })}
              hitSlop={8}
            >
              <AppText variant="label2Bold" color={colors.primary}>
                {t('map.hidingOff')}
              </AppText>
            </Pressable>
          </View>
        ) : null}

        {watchedBy ? (
          <View style={overlayStyles.hideBar}>
            <Ionicons name="eye-outline" size={16} color={overlay.pillText} />
            <AppText variant="label2Bold" color={overlay.pillText}>
              {watchedBy}
            </AppText>
          </View>
        ) : null}

        {permission === 'denied' ? (
          <Pressable onPress={() => Linking.openSettings()} style={styles.permissionBanner}>
            <AppText variant="label2" color={colors.white} style={styles.flex}>
              {t('map.locationDenied')}
            </AppText>
            <AppText variant="label2Bold" color={colors.white}>
              {t('map.openSettings')}
            </AppText>
          </Pressable>
        ) : null}
      </SafeAreaView>

      {/* 위치 수집이 꺼져 있으면 켜자고 묻습니다 (TrackingPrompt 설명) */}
      <TrackingPrompt />

      {/* 대표 리포트 3차: 지도를 3초 누르면 그 자리를 안심존으로 등록할지 묻습니다 */}
      <Popup
        visible={!!holdPick}
        title={t('map.holdAddZoneTitle')}
        message={holdPick?.address || t('placePicker.finding')}
        confirmLabel={t('map.holdAddZoneConfirm')}
        onConfirm={addZoneHere}
        cancelLabel={t('common.cancel')}
        onCancel={() => setHoldPick(null)}
        onDismiss={() => setHoldPick(null)}
      />

      <SnapSheet
        ref={sheetRef}
        snapPoints={[SHEET_COLLAPSED, SHEET_HEIGHT]}
        // 처음엔 지도만 보이게 친구 목록은 접어 둡니다. 끌어 올리면 펼쳐집니다 (대표님 10-08)
        initialIndex={0}
        onIndexChange={setSheetIndex}
        collapseOnBack
        // 아래 메뉴가 지도 위에 떠 있어서(탭 _layout) 시트는 메뉴 위에 둡니다
        bottomInset={navHeight}
        compactHandle
        above={
          clusterPick ? (
            <ClusterPicker friends={clusterPick} onPick={focusFriend} onClose={() => setClusterPick(null)} />
          ) : hospitalPick && showHospitals ? (
            <HospitalCard hospital={hospitalPick} onClose={() => setHospitalPick(null)} />
          ) : activeFriend && previewAt && streetView && can('premiumMap') ? (
            <StreetViewPreview key={activeFriend.id} coordinate={previewAt} name={activeFriend.nickname} onClose={() => setActiveId('me')} />
          ) : (
            // 다른 카드가 없을 때만 배너 광고. 광고 없는 등급·75세 이상·광고를 못 받았을 때는 자리도 남기지 않습니다 (대표 리포트 83)
            <AdBanner />
          )
        }
        header={
          // 새 친구 요청 표시(N)는 요청 목록으로 갑니다. 오른쪽 '친구추가' 는 피그마 v3.3 (처음 쓰는 사람이 설정까지 찾아가지 않게)
          <View style={styles.sheetHeader}>
            <View style={styles.friendsTitle}>
              <Ionicons name="people-outline" size={20} color={colors.text} />
              <AppText variant="body2Bold">{t('map.friends', { count: friends.length })}</AppText>
              {hasNewRequests ? (
                <Pressable onPress={() => router.push('/friends/requests')} hitSlop={8} style={styles.newBadge}>
                  <AppText variant="microBold" color={colors.white}>
                    N
                  </AppText>
                </Pressable>
              ) : null}
            </View>
            <Pressable accessibilityRole="button" onPress={() => router.push('/friends/add')} hitSlop={10} style={styles.addFriend}>
              <Ionicons name="person-add-outline" size={16} color={colors.text} />
              <AppText variant="body2">{t('map.addFriend')}</AppText>
            </Pressable>
          </View>
        }
      >
        {/* 시트에는 친구 목록만 (대표 리포트 7·61). 위치 확인 기록은 나의 프로필 > 위치 확인 기록 으로 옮겼습니다 */}
        <SheetScrollView contentContainerStyle={styles.sheetContent}>
          {friends.map((friend) => (
            <FriendRow
              key={friend.id}
              friend={friend}
              // 10-30 대표님 확정: 친구를 누르면 지도에서 그 친구 위치 (동선은 지도에서 그 친구를 한 번 더 누르면)
              onPress={() => focusFriend(friend)}
            />
          ))}
        </SheetScrollView>
      </SnapSheet>
      </>
      ) : null}
    </View>
  );
}

/** 겹친 친구 묶음 핀 ("3명") */
function ClusterPin({ count, tone, label }: { count: number; tone: 'light' | 'dark'; label: string }) {
  const styles = useStyles();
  const dark = tone === 'dark';
  return (
    <View accessibilityLabel={label} style={[styles.clusterPin, dark ? styles.clusterPinDark : styles.clusterPinLight]}>
      <Ionicons name="people" size={16} color={dark ? '#FFFFFF' : '#0C0D0E'} />
      <AppText variant="body2Bold" color={dark ? '#FFFFFF' : '#0C0D0E'}>
        {label}
      </AppText>
    </View>
  );
}

/** 지도 위 병원: 이름표 + 빨간 십자 동그라미. 피그마가 나오면 모양을 맞춥니다 */
function HospitalPin({ name, tone }: { name: string; tone: 'light' | 'dark' }) {
  const styles = useStyles();
  const dark = tone === 'dark';
  return (
    <View style={styles.hospitalPin}>
      <View style={[styles.hospitalLabel, dark ? styles.clusterPinDark : styles.clusterPinLight]}>
        <AppText variant="microBold" color={dark ? '#FFFFFF' : '#0C0D0E'} numberOfLines={1}>
          {name}
        </AppText>
      </View>
      <View style={styles.hospitalDot}>
        <Ionicons name="medical" size={13} color="#FFFFFF" />
      </View>
    </View>
  );
}

/** 넓게 볼 때 병원 묶음 ("병원 120곳") */
function HospitalClusterPin({ label, tone }: { label: string; tone: 'light' | 'dark' }) {
  const styles = useStyles();
  const dark = tone === 'dark';
  return (
    <View accessibilityLabel={label} style={[styles.hospitalCluster, dark ? styles.clusterPinDark : styles.clusterPinLight]}>
      <View style={styles.hospitalDotSmall}>
        <Ionicons name="medical" size={10} color="#FFFFFF" />
      </View>
      <AppText variant="label2Bold" color={dark ? '#FFFFFF' : '#0C0D0E'}>
        {label}
      </AppText>
    </View>
  );
}

/** 누른 병원: 이름·종별·주소와 전화 */
function HospitalCard({ hospital, onClose }: { hospital: Hospital; onClose: () => void }) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const phone = hospital.phone?.replace(/[^0-9+]/g, '');
  return (
    <View style={styles.floatCard}>
      <View style={styles.floatHeader}>
        <View style={styles.flex}>
          <AppText variant="body2Bold" numberOfLines={1}>
            {hospital.name}
          </AppText>
          {hospital.kind ? (
            <AppText variant="caption" color={colors.textTertiary}>
              {hospital.kind}
            </AppText>
          ) : null}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={t('common.close')} hitSlop={8} onPress={onClose}>
          <Ionicons name="close" size={20} color={colors.textSecondary} />
        </Pressable>
      </View>
      {hospital.address ? (
        <AppText variant="label2" color={colors.textSecondary}>
          {hospital.address}
        </AppText>
      ) : null}
      <Pressable
        accessibilityRole="button"
        disabled={!phone}
        onPress={() => {
          if (phone) void Linking.openURL(`tel:${phone}`);
        }}
        style={[styles.hospitalCall, !phone && styles.disabled]}
      >
        <Ionicons name="call" size={16} color="#FFFFFF" />
        <AppText variant="label1Bold" color="#FFFFFF">
          {phone ? `${t('map.hospitalCall')} ${hospital.phone}` : t('map.hospitalNoPhone')}
        </AppText>
      </Pressable>
      <AppText variant="micro" color={colors.textTertiary}>
        {t('map.hospitalSource')}
      </AppText>
    </View>
  );
}

/** 거의 같은 자리에 있는 친구들 중 고르기 */
function ClusterPicker({ friends, onPick, onClose }: { friends: Friend[]; onPick: (f: Friend) => void; onClose: () => void }) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  return (
    <View style={styles.floatCard}>
      <View style={styles.floatHeader}>
        <AppText variant="body2Bold" style={styles.flex}>
          {t('map.clusterTitle', { count: friends.length })}
        </AppText>
        <Pressable accessibilityRole="button" accessibilityLabel={t('common.close')} hitSlop={8} onPress={onClose}>
          <Ionicons name="close" size={20} color={colors.textSecondary} />
        </Pressable>
      </View>
      {friends.map((f) => (
        <Pressable key={f.id} accessibilityRole="button" onPress={() => onPick(f)} style={styles.pickRow}>
          <Avatar name={f.nickname} imageUrl={f.avatarUrl} />
          <AppText variant="body2" style={styles.flex} numberOfLines={1}>
            {f.nickname}
          </AppText>
          <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
        </Pressable>
      ))}
    </View>
  );
}

/** 고른 친구 자리의 로드뷰 미리보기 (네이버 지도일 때). 누르면 크게 봅니다 */
function StreetViewPreview({ coordinate, name, onClose }: { coordinate: LatLng; name: string; onClose: () => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const open = () => router.push({ pathname: '/street-view', params: { lat: coordinate.latitude, lng: coordinate.longitude, name } });
  return (
    <View style={[styles.floatCard, styles.previewCard]}>
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <StreetViewWeb coordinate={coordinate} />
      </View>
      {/* 미리보기 안에서 돌리지 않고, 누르면 큰 화면으로 */}
      <Pressable accessibilityRole="button" accessibilityLabel={t('map.streetViewOf', { name })} onPress={open} style={StyleSheet.absoluteFill} />
      <View style={styles.previewTop} pointerEvents="box-none">
        <View style={styles.previewLabel}>
          <Ionicons name="man-outline" size={14} color="#FFFFFF" />
          <AppText variant="label2Bold" color="#FFFFFF" numberOfLines={1}>
            {t('map.streetViewOf', { name })}
          </AppText>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={t('common.close')} hitSlop={8} onPress={onClose} style={styles.previewClose}>
          <Ionicons name="close" size={16} color="#FFFFFF" />
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  container: { flex: 1, backgroundColor: '#ECEAE4' },
  flex: { flex: 1 },
  overlayTop: { position: 'absolute', top: 0, left: 0, right: 0 },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: layout.screenPadding, paddingTop: 8 },
  addressBlock: { flex: 1, gap: 4 },
  address: { flex: 1 },
  // 작아진 내위치·거리뷰 버튼은 얼굴 아래 가운데에 둡니다 (12-15 대표 피그마 시안)
  topButtons: { alignItems: 'center', gap: 12, paddingTop: 8 },
  // 피그마 v3.1 지도 메인 (953 폭 → 402): SOS 251 → 약 88, 내위치·로드뷰 약 72. 그림 자체에 바닥 그림자가 있어 바탕을 깔지 않습니다
  // 날씨 배지 바로 아래라, 이미지의 투명 여백까지 눌리는 SOS 가 날씨를 누를 때 열렸습니다 (12-04 보고서).
  // 그래서 눌리는 곳은 그림 아래쪽 72×72 만. 그림(88)은 예전 자리(위 8, 왼쪽 -6) 그대로 겹쳐 그립니다
  sosButton: { width: 72, height: 72, marginTop: 8 + 88 - 72, marginLeft: -6 + (88 - 72) / 2 },
  sosIconWrap: { position: 'absolute', top: -(88 - 72), left: -(88 - 72) / 2 },
  sosBanner: { paddingHorizontal: layout.screenPadding },
  sosIcon: { width: 88, height: 88 },
  // 12-15 대표 피그마: 내위치·거리뷰 버튼은 얼굴의 반 크기로 (지도를 더 넓게 쓰게). 예전 72
  clayButton: { width: CLAY_SIZE, height: CLAY_SIZE },
  // 거리뷰 고르기 중: 버튼 둘레에 파란 고리
  clayButtonOn: { borderRadius: CLAY_SIZE / 2, borderWidth: 2, borderColor: colors.primary },
  clayIcon: { width: CLAY_SIZE, height: CLAY_SIZE },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.4 },
  permissionBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: layout.screenPadding,
    marginTop: 12,
    padding: 12,
    borderRadius: radius.sm,
    backgroundColor: 'rgba(46,52,56,0.9)',
  },
  hideBarLabel: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sheetHeader: {
    height: SHEET_HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
  },
  friendsTitle: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  addFriend: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  newBadge: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetContent: { paddingHorizontal: layout.screenPadding, paddingBottom: 24, gap: 12 },
  clusterPin: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 17,
    borderWidth: 2,
    borderColor: colors.primary,
  },
  clusterPinDark: { backgroundColor: '#0C0D0E' },
  hospitalPin: { alignItems: 'center', gap: 2 },
  hospitalLabel: { maxWidth: 110, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, borderWidth: 1, borderColor: '#E5484D' },
  hospitalDot: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#E5484D',
    borderWidth: 2,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  hospitalDotSmall: { width: 18, height: 18, borderRadius: 9, backgroundColor: '#E5484D', alignItems: 'center', justifyContent: 'center' },
  hospitalCluster: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 30, paddingHorizontal: 10, borderRadius: 15, borderWidth: 2, borderColor: '#E5484D' },
  hospitalCall: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 40, marginTop: 8, borderRadius: radius.sm, backgroundColor: '#E5484D' },
  clusterPinLight: { backgroundColor: '#FFFFFF' },
  floatCard: {
    marginHorizontal: layout.screenPadding,
    marginBottom: 12,
    borderRadius: radius.md,
    backgroundColor: colors.background,
    padding: 12,
    gap: 4,
    elevation: 4,
    shadowColor: '#000000',
    shadowOpacity: 0.15,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  floatHeader: { flexDirection: 'row', alignItems: 'center', paddingBottom: 4 },
  pickRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
  previewCard: { height: 160, padding: 0, overflow: 'hidden', backgroundColor: '#000000' },
  previewTop: { position: 'absolute', top: 8, left: 8, right: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  previewLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 1,
    paddingHorizontal: 10,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  previewClose: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.55)' },
}));

/**
 * 지도 위에 얹는 버튼들 — 앱 화면 색이 아니라 지도 밝기를 따라갑니다.
 *
 * 그림자를 넣는 이유: 알약 바탕(#F7F7F8)이 밝은 지도 바탕과 거의 같은 색이라,
 * 폰에서 재 보니 차이가 1~2 밖에 안 나 버튼이 안 보였습니다. 글자·아이콘만
 * 공중에 떠 있는 것처럼 보입니다.
 */
const BUTTON_SHADOW = {
  elevation: 3,
  shadowColor: '#000000',
  shadowOpacity: 0.18,
  shadowRadius: 4,
  shadowOffset: { width: 0, height: 2 },
} as const;

const useOverlayStyles = makeMapStyles((overlay) => ({
  // 숨기기 모드 띠 (대표 리포트 90)
  hideBar: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 32,
    paddingHorizontal: 14,
    marginTop: 8,
    borderRadius: radius.full,
    backgroundColor: overlay.pill,
    ...BUTTON_SHADOW,
  },
}));

/** 지도를 안 볼 때 보는 친구 없음 (매번 새 배열을 만들지 않게) */
const NO_IDS: string[] = [];
