import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, BatteryBadge, BottomNav, QueryState, SheetScrollView, SnapSheet } from '@/components/ui';
import { useFriends } from '@/features/friends/queries';
import { allRouteCoordinates, formatDuration, minutesSince, routePolylines } from '@/features/journey/routeLayers';
import { useAreaName } from '@/features/location/useAreaName';
import { AppMapView, useMapProvider, type AppMapViewHandle, type MapMarkerItem } from '@/features/map/AppMapView';
import { personPin } from '@/features/map/PinMarker';
import { PLAN_NAMES } from '@/features/policy/policies';
import { usePlan } from '@/features/policy/usePlan';
import { useJourney } from '@/features/settings/queries';
import { isMeId, useAuthStore } from '@/stores/authStore';
import { formatDistance, usePreferencesStore } from '@/stores/preferencesStore';
import { layout, makeStyles, radius, useColors, useMapIsDark, useMapOverlay, useThemeName } from '@/theme';
import { showToast } from '@/utils/toast';
import { formatTimeOfDay } from '@/utils/time';

const PLACE_PIN = require('../../../assets/icons/place-pin.png');
const FALLBACK = { latitude: 37.4979, longitude: 127.0276 };
const SHEET_RATIO = 0.62;
/** 내렸을 때: 손잡이 + 이름 줄만 보임 */
const SHEET_COLLAPSED = 90;

const timeText = (iso: string) => formatTimeOfDay(iso);

/**
 * 피그마: 친구 상세 (283:17712) → 최근 여정 (283:17799) / 나의 최근 여정 (283:26036)
 * 기획: 친구를 누르면 하루 이동 여정과 상호작용 기록, 이동경로를 비공개로 해놨으면 '최근 여정' 안 보임
 *       최근 여정 박스를 누르면 자세한 이동 여정, 장소 이름이 특정되면 제목·아니면 주소만
 */
export default function JourneyScreen() {
  const styles = useStyles();
  const colors = useColors();
  // 제목은 지도 위에 바로 놓여서 앱 글자색이 아니라 지도 밝기를 따릅니다.
  // 앱이 다크면 밝은 지도 위에 흰 글씨가 되어 안 보였습니다 (10-12 실서버 시험)
  const overlay = useMapOverlay();
  const mapIsDark = useMapIsDark();
  const appIsDark = useThemeName() === 'dark';
  const pinTone = mapIsDark || appIsDark ? 'dark' : 'light';
  const { t } = useTranslation();
  const params = useLocalSearchParams<{ userId: string; view?: 'timeline' }>();
  const { userId } = params;
  const me = useAuthStore((s) => s.user);
  const unit = usePreferencesStore((s) => s.distanceUnit);
  const { data: friends = [] } = useFriends();
  const { data: journey, isLoading, isError, refetch } = useJourney(userId);
  const { can, minPlanFor } = usePlan();
  const mapRef = useRef<AppMapViewHandle>(null);

  const isMe = isMeId(userId, me);
  const friend = friends.find((f) => f.id === userId);
  const name = isMe ? me?.nickname : friend?.nickname;
  const [view, setView] = useState<'summary' | 'timeline'>(isMe || params.view === 'timeline' ? 'timeline' : 'summary');

  const lastStop = journey?.stops[journey.stops.length - 1];
  // 친구는 지금 위치(실시간)를 먼저 봅니다. 마지막 머문 곳은 이동 중이면 한참 뒤쪽이라 로드뷰·핀이 엉뚱했습니다 (대표 리포트 5)
  const current = (!isMe ? friend?.location : null) ?? lastStop ?? friend?.location ?? null;
  // 거리뷰(로드뷰)는 네이버 지도일 때만 (대표님 10-12)
  const streetView = useMapProvider(current ?? FALLBACK) === 'naver';
  const areaName = useAreaName(current);

  const { height: screenHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const navHeight = layout.tabBarHeight + insets.bottom;
  const expandedHeight = Math.round(screenHeight * SHEET_RATIO) - navHeight;
  // 지도가 시트에 가려지지 않도록 현재 시트 높이만큼 아래 여백
  const [sheetHeight, setSheetHeight] = useState(expandedHeight);

  useEffect(() => {
    if (journey) mapRef.current?.fitTo(allRouteCoordinates(journey));
  }, [journey, sheetHeight]);

  const markers = useMemo<MapMarkerItem[]>(() => {
    if (!current || !name) return [];
    // 핀: 캐릭터가 있으면 캐릭터, 없으면 이름 (PinMarker.tsx)
    const avatarUrl = isMe ? me?.avatarUrl : friend?.avatarUrl;
    return [{ id: 'person', coordinate: current, zIndex: 5, ...personPin({ name, avatarUrl, active: isMe, tone: pinTone }) }];
  }, [current, name, friend, isMe, me, pinTone]);

  const battery = journey?.batteryLevel ?? friend?.batteryLevel;

  return (
    <View style={styles.container}>
      <AppMapView
        ref={mapRef}
        initialCenter={current ?? FALLBACK}
        initialDelta={0.02}
        markers={markers}
        polylines={journey ? routePolylines(journey) : []}
        padding={{ top: 100, right: 20, bottom: sheetHeight + navHeight, left: 20 }}
      />

      <StatusBar style={mapIsDark ? 'light' : 'dark'} />
      <SafeAreaView edges={['top']} style={styles.top} pointerEvents="box-none">
        <View style={styles.titleRow}>
          <Pressable accessibilityRole="button" onPress={() => (view === 'timeline' && !isMe && params.view !== 'timeline' ? setView('summary') : router.back())} hitSlop={8}>
            <Ionicons name="chevron-back" size={26} color={overlay.text} />
          </Pressable>
          <AppText variant="title1" color={overlay.text} numberOfLines={1} style={styles.flex}>
            {areaName ?? ''}
          </AppText>
        </View>
      </SafeAreaView>

      {/* 기획: 바텀시트를 내리면 이동 경로를 지도로 볼 수 있음 */}
      <SnapSheet
        snapPoints={[SHEET_COLLAPSED, expandedHeight]}
        bottomInset={navHeight}
        onIndexChange={(index) => setSheetHeight(index === 0 ? SHEET_COLLAPSED : expandedHeight)}
        header={
          <View style={styles.nameRow}>
            <AppText variant="title2" style={styles.flex} numberOfLines={1}>
              {isMe ? t('journey.myTitle') : name}
            </AppText>
            {battery != null ? <BatteryBadge level={battery} textVariant="micro" /> : null}
          </View>
        }
      >
        <SheetScrollView contentContainerStyle={styles.sheetContent}>
          <QueryState loading={isLoading} error={isError} onRetry={() => void refetch()} />

          {!isLoading && !isError && view === 'summary' ? (
            <>
              <NowRow />
              {friend?.location?.address ? <AppText variant="label1">{friend.location.address}</AppText> : null}
              {/* 로드뷰(거리뷰)로 그 자리를 눈으로 확인 (WBS 10.5 유료 지도) */}
              {current && streetView ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() =>
                    can('premiumMap')
                      ? router.push({ pathname: '/street-view', params: { lat: current.latitude, lng: current.longitude, name } })
                      : showToast(t('streetView.premiumOnly', { plan: PLAN_NAMES[minPlanFor('premiumMap')] }))
                  }
                  style={styles.routeLink}
                >
                  <Ionicons name="man-outline" size={18} color={colors.textSecondary} />
                  <AppText variant="label1" color={colors.textSecondary}>
                    {t('map.streetView')}
                  </AppText>
                </Pressable>
              ) : null}
              {/* 오늘 다녀간 곳이 0곳이면 카드 전체가 첫·마지막 방문지를 전제로 해서 그리지 않습니다 (10-07 오류) */}
              {journey && journey.stops.length > 0 ? (
                <Pressable accessibilityRole="button" onPress={() => setView('timeline')} style={styles.card}>
                  <View style={styles.cardHeader}>
                    <AppText variant="title4" style={styles.flex}>
                      {t('journey.recent')}
                    </AppText>
                    <Ionicons name="chevron-forward" size={20} color={colors.textTertiary} />
                  </View>
                  <AppText variant="label1" color={colors.textSecondary}>
                    {t('journey.todayRange', { from: timeText(journey.stops[0].arrivedAt), to: lastStop ? timeText(lastStop.arrivedAt) : '' })}
                  </AppText>
                  <View style={styles.distance}>
                    <Image source={PLACE_PIN} style={styles.pin} />
                    <AppText variant="headline">{formatDistance(journey.totalDistanceM, unit)}</AppText>
                  </View>
                  <View style={styles.fromTo}>
                    <View style={styles.fromToRow}>
                      <Ionicons name="ellipse-outline" size={12} color={colors.textTertiary} />
                      <AppText variant="label1" color={colors.textSecondary}>
                        {journey.stops[0].address}
                      </AppText>
                    </View>
                    <View style={styles.fromToLine} />
                    <View style={styles.fromToRow}>
                      <Ionicons name="location" size={13} color={colors.textTertiary} />
                      <AppText variant="label1" color={colors.textSecondary}>
                        {lastStop?.address}
                      </AppText>
                    </View>
                  </View>
                </Pressable>
              ) : (
                // 경로를 숨긴 친구(journey 없음)와 오늘 아직 머문 곳이 없는 친구(0곳)는 다른 말입니다.
                // 계속 이동만 한 친구에게 "공개하지 않은 친구" 가 떠서 지도 경로와 어긋났습니다 (10-12 실서버 시험)
                <AppText variant="label1" color={colors.textMuted}>
                  {journey ? t('journey.noStopsYet') : t('journey.hidden')}
                </AppText>
              )}
            </>
          ) : null}

          {!isLoading && view === 'timeline' && journey ? (
            <>
              <View style={styles.summaryRow}>
                <AppText variant="body2Bold" style={styles.flex}>
                  {t('history.totalDistance', { distance: formatDistance(journey.totalDistanceM, unit) })}
                </AppText>
                <View style={styles.visited}>
                  <Image source={PLACE_PIN} style={styles.pinSmall} />
                  <AppText variant="body2Bold">{t('history.visited', { count: journey.stops.length })}</AppText>
                </View>
              </View>
              <NowRow />
              {journey.stops.map((stop, i) => (
                <View key={stop.arrivedAt} style={styles.timelineItem}>
                  {i > 0 && stop.movedMinutesBefore ? (
                    <View style={styles.chip}>
                      <AppText variant="body2">{t('journey.moved', { minutes: stop.movedMinutesBefore })}</AppText>
                    </View>
                  ) : null}
                  <Pressable onPress={() => mapRef.current?.moveTo(stop, 0.005)} style={styles.stop}>
                    <View style={styles.stopText}>
                      <AppText variant="listTitle" color={colors.text} numberOfLines={1}>
                        {stop.placeName ?? stop.address}
                      </AppText>
                      {stop.placeName ? (
                        <AppText variant="body1" color={STOP_SUB} numberOfLines={1}>
                          {stop.address}
                        </AppText>
                      ) : null}
                    </View>
                    <AppText variant="label1" color={STOP_SUB}>
                      {timeText(stop.arrivedAt)}
                    </AppText>
                  </Pressable>
                </View>
              ))}
              {lastStop && !lastStop.leftAt ? (
                <View style={styles.chip}>
                  <AppText variant="body2">{t('journey.staying', { duration: formatDuration(minutesSince(lastStop.arrivedAt)) })}</AppText>
                </View>
              ) : null}
            </>
          ) : null}

          {!isLoading && journey ? (
            <Pressable accessibilityRole="button" onPress={() => router.push(`/journey/route/${userId}`)} style={styles.routeLink}>
              <Ionicons name="map-outline" size={18} color={colors.textSecondary} />
              <AppText variant="label1" color={colors.textSecondary}>
                {t('journey.viewRoute')}
              </AppText>
            </Pressable>
          ) : null}
        </SheetScrollView>
      </SnapSheet>
      <View style={styles.nav}>
        <BottomNav active="map" />
      </View>
    </View>
  );
}

function NowRow() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  return (
    <View style={styles.now}>
      <View style={styles.nowDot} />
      <AppText variant="label1">{t('journey.now')}</AppText>
    </View>
  );
}

/** 피그마 값 그대로 (theme 토큰에 없는 색) */
const STOP_SUB = '#737373';

const useStyles = makeStyles((colors) => ({
  container: { flex: 1, backgroundColor: '#ECEAE4' },
  flex: { flex: 1 },
  top: { position: 'absolute', top: 0, left: 0, right: 0, paddingHorizontal: layout.screenPadding },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingTop: 12 },
  nav: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  routeLink: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 12 },
  sheetContent: { paddingHorizontal: layout.screenPadding, paddingBottom: 24, gap: 12 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: layout.screenPadding, paddingBottom: 12 },
  now: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  nowDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.check },
  card: { borderRadius: radius.md, backgroundColor: colors.surface, padding: 12, gap: 8 },
  cardHeader: { flexDirection: 'row', alignItems: 'center' },
  distance: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  pin: { width: 48, height: 48 },
  pinSmall: { width: 28, height: 28 },
  fromTo: { gap: 2 },
  fromToRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fromToLine: { width: 1, height: 12, marginLeft: 6, backgroundColor: colors.textMuted },
  summaryRow: { flexDirection: 'row', alignItems: 'center' },
  visited: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  timelineItem: { gap: 12 },
  // 이동 구간 카드 (피그마: 높이 50, 채움 #EBEDEE, 모서리 14, 안쪽 12/16).
  // 다크에서는 카드가 밝은 채로 남아 그 위 글자(밝은 색)가 안 보여, 테마 색을 씁니다
  chip: {
    justifyContent: 'center',
    minHeight: 50,
    borderRadius: 14,
    backgroundColor: colors.surface,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  // 머문 장소 (피그마: 높이 74, 모서리 10, 안쪽 10/12)
  stop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    minHeight: 74,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  stopText: { flex: 1, gap: 4 },
}));
