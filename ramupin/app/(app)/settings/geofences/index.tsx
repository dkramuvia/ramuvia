import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PanResponder, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, BottomNav, Button, Header, Popup } from '@/components/ui';
import { AppMapView, type AppMapViewHandle, type MapCircleItem, type MapMarkerItem } from '@/features/map/AppMapView';
import { PLACE_PIN_ANCHOR, PlacePin } from '@/features/map/PlacePin';
import { describePlaceReadable, isCoordinateText } from '@/features/location/address';
import { zoneDraft } from '@/features/geofence/zoneDraft';
import { usePlan } from '@/features/policy/usePlan';
import { useGeofences, useRemoveGeofence, useSaveGeofence } from '@/features/settings/queries';
import { layout, makeStyles, radius, useColors, withAlpha } from '@/theme';
import type { Geofence } from '@/types/models';
import { showToast } from '@/utils/toast';

const FALLBACK_CENTER = { latitude: 37.4979, longitude: 127.0276 };
const SHEET_HEIGHT = 440;
/** 내린 패널 높이: 손잡이 + 등록 개수 + 하단 탭 */
const COLLAPSED_HEIGHT = 150;

/**
 * 피그마: 지오펜스 설정 (125:56753) / 메뉴 (125:56811) / 삭제 확인 (125:56812)
 * 기획: 점 세 개 → 활성화·비활성화 / 수정하기 / 삭제, 수정하기에서 위치와 이름 변경
 *
 * 10-26 대표님: 장소(즐겨찾기)와 지오펜스 한도 통합. 장소는 placeLimit 까지 저장하고,
 * 그중 드나들 때 알림을 켠 곳(=안심존)은 geofenceAlertLimit 까지입니다. 알림을 끈 장소는 즐겨찾기로 남습니다.
 */
export default function GeofencesScreen() {
  const styles = useStyles();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  const mapRef = useRef<AppMapViewHandle>(null);
  const { data: geofences = [], isFetched } = useGeofences();
  const save = useSaveGeofence();
  const remove = useRemoveGeofence();
  const { limit, policy } = usePlan();
  const [menuId, setMenuId] = useState<string | null>(null);
  const listRef = useRef<ScrollView>(null);
  // 메뉴를 펼치면 메뉴 끝까지 보이게 목록을 내립니다 (목록 높이·장소 위치·스크롤 위치)
  const listHeight = useRef(0);
  const listScroll = useRef(0);
  const itemY = useRef(new Map<string, number>());
  const revealMenu = (id: string, menuY: number, menuHeight: number) => {
    const bottom = (itemY.current.get(id) ?? 0) + menuY + menuHeight + 16;
    if (bottom > listScroll.current + listHeight.current) listRef.current?.scrollTo({ y: bottom - listHeight.current, animated: true });
  };
  const [deleting, setDeleting] = useState<Geofence | null>(null);
  /** 대표 리포트 19: 아래 패널을 내려 지도를 넓게 볼 수 있게 */
  const [collapsed, setCollapsed] = useState(false);
  /**
   * 손잡이·등록 개수 줄을 위아래로 밀어도 패널이 펼쳐지고 접힙니다 (12-07 대표: 눌러야만 열리고 끌리지 않음).
   * 아래로 밀면 접고, 위로 밀면 펼칩니다. 누르기는 그대로 전환
   */
  const [panelSwipe] = useState(() =>
    PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_e, g) => Math.abs(g.dy) > 8 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderRelease: (_e, g) => {
        if (g.dy > 24 || g.vy > 0.5) setCollapsed(true);
        else if (g.dy < -24 || g.vy < -0.5) setCollapsed(false);
      },
      onPanResponderTerminationRequest: () => false,
    }),
  );

  // 등록된 안심존이 모두 보이게 한 번 맞춤
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || geofences.length === 0) return;
    fitted.current = true;
    if (geofences.length === 1) mapRef.current?.moveTo(geofences[0].center, 0.01);
    else mapRef.current?.fitTo(geofences.map((g) => g.center));
  }, [geofences]);

  // 대표 리포트 19·3차(저장 뒤 화면이 움직이지 않음): 추가하거나 위치·반경을 고쳐 저장하고 돌아오면
  // 그 안심존으로 지도를 옮기고 패널을 내립니다
  const known = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    // 처음 불러온 목록은 "새로 저장" 이 아닙니다
    if (!isFetched) return;
    const before = known.current;
    const spot = (g: Geofence) => `${g.center.latitude},${g.center.longitude},${g.radiusM}`;
    known.current = new Map(geofences.map((g) => [g.id, spot(g)]));
    if (!before) return;
    const saved = geofences.find((g) => before.get(g.id) !== spot(g));
    if (!saved) return;
    setCollapsed(true);
    // 패널 높이가 바뀐 뒤에 옮겨야 핀이 보이는 곳 가운데에 옵니다
    setTimeout(() => mapRef.current?.moveTo(saved.center, 0.01), 300);
  }, [geofences, isFetched]);

  const focusZone = (g: Geofence) => {
    setCollapsed(true);
    mapRef.current?.moveTo(g.center, 0.01);
  };

  // 대표 리포트 76: 정책을 못 받았을 때 0개로 보여 "0개 중 0개 남음" 이 되고 추가가 막혔습니다.
  // 받기 전에는 '-' 로 보이고 추가는 막지 않습니다 (한도는 서버가 다시 확인합니다)
  const policyLoaded = !!policy;
  const placeLimit = limit('placeLimit');
  const remaining = Math.max(0, placeLimit - geofences.length);
  const alertLimit = limit('geofenceAlertLimit');
  const alertCount = geofences.filter((g) => g.enabled).length;

  const toggleAlert = (g: Geofence) => {
    if (!g.enabled && alertCount >= alertLimit) {
      showToast(alertLimit === 0 ? t('geofence.alertNotAllowed') : t('geofence.alertLimitReached', { limit: alertLimit }));
      return;
    }
    save.mutate({ ...g, enabled: !g.enabled });
  };

  const markers = useMemo<MapMarkerItem[]>(
    () =>
      geofences.map((g) => ({
        id: g.id,
        coordinate: g.center,
        children: <PlacePin label={g.name} disabled={!g.enabled} safe={g.enabled} />,
        anchor: PLACE_PIN_ANCHOR,
        trackKey: `${g.name}|${g.enabled}`,
        onPress: () => router.push({ pathname: '/settings/geofences/edit', params: { id: g.id } }),
      })),
    [geofences],
  );
  const circles = useMemo<MapCircleItem[]>(
    () =>
      geofences
        .filter((g) => g.enabled)
        .map((g) => ({ id: g.id, center: g.center, radiusM: g.radiusM, fillColor: 'rgba(124,109,103,0.18)', strokeColor: 'rgba(124,109,103,0.6)' })),
    [geofences],
  );

  const add = () => {
    if (policyLoaded && remaining <= 0) {
      showToast(t('geofence.limitReachedUpgrade', { limit: placeLimit }));
      return;
    }
    router.push('/settings/geofences/edit');
  };

  return (
    <View style={styles.container}>
      <AppMapView
        ref={mapRef}
        initialCenter={geofences[0]?.center ?? FALLBACK_CENTER}
        initialDelta={0.3}
        markers={markers}
        circles={circles}
        padding={{ top: 120, right: 0, bottom: collapsed ? COLLAPSED_HEIGHT : SHEET_HEIGHT, left: 0 }}
      />

      <View style={styles.top} pointerEvents="box-none">
        {/* 머리글 바탕이 시계·배터리 자리까지 덮어야 합니다. 안 그러면 그 줄만 지도가 비쳐
            흰 글자가 밝은 지도 위에 놓입니다 */}
        <View style={[styles.headerBg, { paddingTop: insets.top }]}>
          <Header title={t('screens.geofences')} />
        </View>
        <View style={styles.remaining}>
          <AppText variant="label1" color={colors.textSecondary}>
            {policyLoaded
              ? `${t('geofence.usage', { limit: placeLimit, used: geofences.length })} · ${t('geofence.alertCount', { count: alertCount, limit: alertLimit })}`
              : t('geofence.usage', { limit: '-', used: geofences.length })}
          </AppText>
        </View>
      </View>

      <View style={[styles.sheet, !collapsed && styles.sheetOpen]}>
        <View {...panelSwipe.panHandlers}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(collapsed ? 'geofence.expandPanel' : 'geofence.collapsePanel')}
          onPress={() => setCollapsed(!collapsed)}
          hitSlop={12}
          style={styles.grabberHit}
        >
          <View style={styles.grabber} />
        </Pressable>
        <Pressable style={[styles.countBar, collapsed && styles.countBarCollapsed]} onPress={() => setCollapsed(!collapsed)}>
          <AppText variant="label1Bold" color={colors.white}>
            {t('geofence.registered', { count: geofences.length })}
          </AppText>
        </Pressable>
        </View>
        {collapsed ? null : (
        <>
        <ScrollView
          ref={listRef}
          contentContainerStyle={styles.list}
          onLayout={(e) => (listHeight.current = e.nativeEvent.layout.height)}
          onScroll={(e) => (listScroll.current = e.nativeEvent.contentOffset.y)}
          scrollEventThrottle={100}
        >
          {geofences.length === 0 ? (
            <AppText variant="label1" color={colors.textMuted} align="center">
              {t('geofence.empty')}
            </AppText>
          ) : null}
          {geofences.map((g) => (
            <View key={g.id} style={styles.item} onLayout={(e) => itemY.current.set(g.id, e.nativeEvent.layout.y)}>
              <View style={styles.itemTitle}>
                <Pressable onPress={() => focusZone(g)} style={[styles.flex, styles.nameRow]}>
                  {/* 12-15 대표 피그마: 이름 앞 아이콘으로 안심존(드나들 때 알림 켬)과 그냥 등록한 장소(즐겨찾기)를 구분합니다.
                      다른 기기에서도 같은 목록(서버의 enabled)으로 그리므로 똑같이 보입니다 */}
                  <ZoneKindIcon safe={g.enabled} />
                  <AppText variant="body2Bold" color={g.enabled ? colors.text : colors.textMuted} style={styles.flex} numberOfLines={1}>
                    {g.name}
                    {g.enabled ? '' : ` · ${t('geofence.disabled')}`}
                  </AppText>
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel={t('geofence.menu')} hitSlop={10} onPress={() => {
                    setMenuId(menuId === g.id ? null : g.id);
                  }}>
                  <Ionicons name="ellipsis-horizontal" size={22} color={colors.text} />
                </Pressable>
              </View>
              <View style={styles.addressBox}>
                <ZoneAddress zone={g} />
              </View>
              {menuId === g.id ? (
                <View style={styles.menu} onLayout={(e) => revealMenu(g.id, e.nativeEvent.layout.y, e.nativeEvent.layout.height)}>
                  <MenuAction
                    label={t(g.enabled ? 'geofence.disable' : 'geofence.enable')}
                    onPress={() => {
                      setMenuId(null);
                      toggleAlert(g);
                    }}
                  />
                  {g.enabled ? (
                    <MenuAction
                      label={t('geofence.alertSettings')}
                      onPress={() => {
                        // 기존 안심존 › 더보기 › 알림 설정 (보완 4.17)
                        setMenuId(null);
                        zoneDraft.set(g);
                        router.push('/settings/geofences/alerts');
                      }}
                    />
                  ) : null}
                  <MenuAction
                    label={t('geofence.edit')}
                    onPress={() => {
                      setMenuId(null);
                      router.push({ pathname: '/settings/geofences/edit', params: { id: g.id } });
                    }}
                  />
                  <MenuAction
                    label={t('geofence.delete')}
                    danger
                    onPress={() => {
                      setMenuId(null);
                      setDeleting(g);
                    }}
                  />
                </View>
              ) : null}
            </View>
          ))}
        </ScrollView>
        <View style={styles.addWrap}>
          <Button label={t('geofence.add')} variant="brownLight" size="lg" onPress={add} />
        </View>
        </>
        )}
        <BottomNav active="map" />
      </View>

      <Popup
        visible={!!deleting}
        title={t('geofence.deleteTitle', { name: deleting?.name })}
        message={t('geofence.deleteMessage')}
        cancelLabel={t('common.cancel')}
        onCancel={() => setDeleting(null)}
        onDismiss={() => setDeleting(null)}
        confirmLabel={t('geofence.delete')}
        onConfirm={() => {
          // 12-15 대표 피그마 '안전지역 삭제가 안됨': 예전에는 서버 응답이 올 때까지 창이 그대로 있고, 실패하면 아무 안내 없이
          // 창만 남아 삭제가 안 되는 것처럼 보였습니다. 누르면 바로 닫고 목록에서 빼며, 실패하면 알려 주고 되돌립니다 (useRemoveGeofence)
          if (!deleting) return;
          setDeleting(null);
          remove.mutate(deleting.id);
        }}
      />
    </View>
  );
}

/**
 * 장소 주소. 예전에 주소를 못 찾아 좌표 글자로 저장된 곳은 다시 찾아 주소로 보입니다 (12-07 대표: 좌표가 숫자로 보임).
 * 다시 찾아도 없으면 저장된 그대로(좌표)
 */
function ZoneAddress({ zone }: { zone: Geofence }) {
  const colors = useColors();
  // 다시 찾은 주소와, 그때 저장돼 있던 주소 (저장된 주소가 바뀌면 다시 찾은 것은 버림)
  const [found, setFound] = useState<{ from: string; address: string } | null>(null);
  const { latitude, longitude } = zone.center;
  const text = found && found.from === zone.address ? found.address : zone.address;
  useEffect(() => {
    if (!isCoordinateText(zone.address)) return;
    let cancelled = false;
    const from = zone.address;
    void describePlaceReadable({ latitude, longitude }, () => cancelled).then((p) => {
      if (!cancelled && p && !isCoordinateText(p.address)) setFound({ from, address: p.address });
    });
    return () => {
      cancelled = true;
    };
  }, [zone.address, latitude, longitude]);
  return (
    <AppText variant="label1" color={colors.textSecondary} numberOfLines={1}>
      {text}
    </AppText>
  );
}

/** 장소 이름 앞 아이콘: 안심존(알림 켬)은 방패, 즐겨찾기(알림 끔)는 별 */
function ZoneKindIcon({ safe }: { safe: boolean }) {
  const colors = useColors();
  return <Ionicons name={safe ? 'shield-checkmark' : 'star-outline'} size={18} color={safe ? colors.primary : colors.textMuted} />;
}

function MenuAction({ label, onPress, danger }: { label: string; onPress: () => void; danger?: boolean }) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.menuItem}>
      <AppText variant="label1" color={danger ? colors.danger : colors.text}>
        {label}
      </AppText>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  container: { flex: 1, backgroundColor: '#ECEAE4' },
  flex: { flex: 1 },
  top: { position: 'absolute', top: 0, left: 0, right: 0, gap: 8 },
  // 지도 위지만 화면 머리글이라 테마 색을 씁니다 (지도가 비쳐 보이게 반투명)
  headerBg: { backgroundColor: withAlpha(colors.background, 0.92) },
  remaining: {
    marginHorizontal: layout.screenPadding,
    height: 32,
    borderRadius: radius.xs,
    backgroundColor: withAlpha(colors.background, 0.95),
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    backgroundColor: colors.background,
  },
  // 대표 11-26 "안심존이 신규 저장 안 됨": 접을 때 height: undefined 로 높이를 지우려 했으나 지금 RN 은 그 값을 무시해
  // 패널이 그대로 높게 남았습니다 → 목록·추가 버튼만 사라지고 빈 패널이 새 안심존을 가려 저장이 안 된 것처럼 보였습니다.
  // 높이는 펼쳤을 때만 줍니다 (접으면 내용 높이)
  sheetOpen: { height: SHEET_HEIGHT },
  grabberHit: { alignSelf: 'stretch', alignItems: 'center' },
  grabber: { width: 58, height: 4, borderRadius: 2, backgroundColor: '#B9B9B9', marginVertical: 12 },
  countBar: {
    marginHorizontal: 24,
    height: 32,
    borderRadius: radius.xs,
    backgroundColor: colors.brown,
    alignItems: 'center',
    justifyContent: 'center',
  },
  list: { paddingHorizontal: layout.screenPadding, paddingVertical: 16, gap: 20 },
  item: { gap: 8 },
  itemTitle: { flexDirection: 'row', alignItems: 'center' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  addressBox: { borderRadius: radius.xs, backgroundColor: colors.surfaceStrong, paddingHorizontal: 12, paddingVertical: 8 },
  // 대표 11-26: 아래쪽 장소의 메뉴가 목록 영역에 잘려 '알림 끄기'만 보이고 수정·삭제가 가려졌습니다
  // (목록 위에 띄우던 메뉴) → 그 장소 아래에 펼칩니다
  menu: {
    alignSelf: 'flex-end',
    borderRadius: 8,
    backgroundColor: colors.card,
    paddingVertical: 4,
    elevation: 6,
    shadowColor: colors.black,
    shadowOpacity: 0.15,
    shadowRadius: 8,
  },
  menuItem: { paddingHorizontal: 20, paddingVertical: 10 },
  addWrap: { paddingHorizontal: 16, paddingBottom: 8 },
  // 내린 상태에서 등록 개수와 하단 탭 사이 간격
  countBarCollapsed: { marginBottom: 12 },
}));
