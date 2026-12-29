import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Animated, Keyboard, KeyboardAvoidingView, PanResponder, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppText, Button, Popup, Switch, TextField } from '@/components/ui';
import { describePlaceReadable, isCoordinateText, searchPlace } from '@/features/location/address';
import { useAreaName } from '@/features/location/useAreaName';
import { useMyLocation } from '@/features/location/useMyLocation';
import { AppMapView, type AppMapViewHandle } from '@/features/map/AppMapView';
import { PLACE_PIN_HEIGHT, PlacePin } from '@/features/map/PlacePin';
import { RadiusSlider } from '@/features/geofence/RadiusSlider';
import { zoneDraft } from '@/features/geofence/zoneDraft';
import { distanceM } from '@/features/location/geo';
import { usePlan } from '@/features/policy/usePlan';
import { useGeofences, useSaveGeofence } from '@/features/settings/queries';
import { layout, makeStyles, radius, typography, useColors, useMapIsDark, useMapOverlay, withAlpha } from '@/theme';
import type { GeofenceKind, LatLng } from '@/types/models';
import { showToast } from '@/utils/toast';

const FALLBACK_CENTER: LatLng = { latitude: 37.4979, longitude: 127.0276 };
/** 반경 기본값 (보완 4.16 제안 300m). 100m ~ 1km, 50m 단위 */
const DEFAULT_RADIUS = 300;
const KINDS: GeofenceKind[] = ['home', 'work', 'school', 'hospital', 'other'];
const NAME_MAX = 10;
/** 접힌 시트가 가리는 높이 (재기 전 첫 값). 지도 가운데(핀)를 접힌 시트 위 빈 곳의 가운데로 맞춥니다 */
const COMPACT_SPACE_GUESS = 200;
/** 손잡이를 이만큼(px) 넘게 끌어야 끄는 것으로 봅니다. 그보다 작으면 누르기(펼침/접힘 전환) */
const DRAG_START_PX = 6;
/** 이보다 빠르게 튕기면 거리와 상관없이 그 방향으로 */
const FLING_VELOCITY = 0.5;
/** 지도를 멈추고 이만큼 지나면 주소를 찾습니다 */
const CENTER_SETTLE_MS = 400;

/**
 * 피그마: 지오펜스 등록 (125:58756 / 이름 입력 125:58789 / 추가됨 125:58855)
 * 기획: 장소를 꾹 누르면 위치핀, 핀을 옮기면 주소가 바뀜, 검색 가능, 이름 입력 후 등록
 * 지도 중앙 고정 핀 방식으로 구현 (장소 선택 지도와 같은 조작)
 *
 * 보완 4.16 (피그마 v2.4 1015:55818): 반경 슬라이더 100m~1km, 종류(집·직장·학교·병원·기타), 겹치는 안심존 경고.
 * 알림을 켜면 [다음 · 알림 받을 사람] 으로 2단계(alerts.tsx, 4.17)에 갑니다.
 *
 * 10-26 대표님: 장소(즐겨찾기)와 안심존을 한 한도로. "드나들 때 알림" 을 켠 장소가 안심존이고
 * (geofenceAlertLimit 곳까지), 끈 장소는 즐겨찾기로만 저장됩니다.
 */
export default function GeofenceEditScreen() {
  const styles = useStyles();
  const colors = useColors();
  // 제목·뒤로가기가 지도 위에 바로 얹혀 있어, 앱 화면 색이 아니라 지도 밝기를 따라갑니다
  const overlay = useMapOverlay();
  const mapIsDark = useMapIsDark();
  const { t } = useTranslation();
  // lat·lng: 지도 탭에서 길게 눌러 고른 자리 (대표 리포트 3차: 지도를 길게 눌러 안심존 등록)
  const { id, lat, lng } = useLocalSearchParams<{ id?: string; lat?: string; lng?: string }>();
  const picked = useMemo<LatLng | null>(() => (lat && lng ? { latitude: Number(lat), longitude: Number(lng) } : null), [lat, lng]);
  const { data: geofences = [] } = useGeofences();
  const existing = geofences.find((g) => g.id === id);
  const save = useSaveGeofence();
  const mapRef = useRef<AppMapViewHandle>(null);
  const { location } = useMyLocation();
  const { limit, policy } = usePlan();
  const placeLimit = limit('placeLimit');
  // 알림을 켤 수 있는 장소 수. 0 이면 이 등급에서는 진입·이탈 알림을 쓸 수 없습니다 (서버도 같은 값으로 막습니다)
  const alertLimit = limit('geofenceAlertLimit');
  // 이 장소를 빼고 이미 알림을 켠 곳
  const otherAlerts = geofences.filter((g) => g.enabled && g.id !== id).length;
  const canAlert = otherAlerts < alertLimit;

  const [center, setCenter] = useState<LatLng | null>(existing?.center ?? picked);
  const [address, setAddress] = useState('');
  const [name, setName] = useState(existing?.name ?? '');
  const [radiusM, setRadiusM] = useState(existing?.radiusM ?? DEFAULT_RADIUS);
  const [kind, setKind] = useState<GeofenceKind>(existing?.kind ?? 'home');
  const [query, setQuery] = useState('');
  const [added, setAdded] = useState<{ name: string; address: string } | null>(null);
  // 저장 팝업 문구: 고칠 때는 "추가됨" 이 아니라 "수정됨" (12-04 A32 리포트 E-02)
  const savedKey = existing ? 'updated' : 'added';
  // 새 장소는 알림을 켤 자리가 남아 있으면 켠 채로 시작합니다
  const [alertOn, setAlertOn] = useState(existing ? existing.enabled : canAlert);
  // 목록이 늦게 와서 자리가 없다는 것을 나중에 알면 끕니다 (새 장소만)
  useEffect(() => {
    if (!existing && !canAlert) setAlertOn(false);
  }, [existing, canAlert]);
  const areaName = useAreaName(center);

  // 새로 등록할 때는 내 위치에서 시작 (지도에서 고른 자리가 있으면 그곳)
  const started = useRef(!!id || !!picked);
  useEffect(() => {
    if (!picked) return;
    setTimeout(() => mapRef.current?.moveTo(picked, 0.004), 300);
  }, [picked]);
  useEffect(() => {
    if (started.current || !location) return;
    started.current = true;
    mapRef.current?.moveTo(location, 0.004);
    setCenter(location);
  }, [location]);

  /**
   * 고칠 때는 저장된 자리로 한 번 옮깁니다.
   * 처음 카메라(initialCenter)만 두면 아래 시트만큼의 여백이 나중에 붙으면서 가운데가 여백 절반만큼 밀려,
   * 수정 화면을 열기만 해도 주소가 바뀌고 그대로 저장하면 안심존이 옮겨졌습니다 (10-13 폰에서 확인)
   */
  const placed = useRef(false);
  useEffect(() => {
    if (placed.current || !existing) return;
    placed.current = true;
    const target = existing.center;
    setCenter(target);
    // 목록을 다시 받아 existing 이 바뀌어도 취소되지 않게 정리 함수를 두지 않습니다 (화면을 떠나면 mapRef 가 비어 아무 일도 없음)
    setTimeout(() => mapRef.current?.moveTo(target, 0.004), 300);
  }, [existing]);

  /**
   * 고칠 때 사용자가 지도를 끌거나 검색하기 전에는 저장된 자리·주소를 그대로 둡니다.
   * 카메라가 자리 잡으며 생기는 작은 움직임도 중심으로 받아 주소를 다시 찾아, 이름만 바꿔 저장해도
   * 주소와 좌표가 저장할 때마다 바뀌었습니다 (12-04 A32 리포트 E-02)
   */
  const moved = useRef(false);
  const onCenterChange = (next: LatLng) => {
    if (existing && !moved.current) return;
    setCenter(next);
  };

  useEffect(() => {
    if (!center) return;
    // 예전에 주소를 못 찾아 좌표로 저장된 곳은 다시 찾아 봅니다 (12-07 대표: 좌표가 숫자로 보임)
    if (existing && !moved.current && existing.address && !isCoordinateText(existing.address)) {
      setAddress(existing.address);
      return;
    }
    let cancelled = false;
    // 옮긴 자리의 주소를 찾는 동안 예전 주소를 그대로 두면 바뀌지 않은 것처럼 보이고 그 주소로 저장될 수 있어 비웁니다 ('주소 확인 중')
    setAddress('');
    // 지도가 멈추고 잠깐 기다렸다 찾습니다 (12-15 대표 피그마: 네이버 지도에서 주소가 한참 걸리다 좌표로 나옴).
    // 장소 선택 지도(place-picker)와 같은 방식입니다
    const timer = setTimeout(() => {
      void describePlaceReadable(center, () => cancelled).then((p) => {
        if (!cancelled && p) setAddress(p.address);
      });
    }, CENTER_SETTLE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [center, existing]);

  /**
   * 종류 칩(집·직장·학교·병원)을 누르면 이름에도 넣습니다 (12-07 대표: 이름 칩을 눌러도 이름이 안 들어감).
   * 직접 쓴 이름은 지우지 않습니다 — 비어 있거나 다른 칩이 넣은 이름일 때만 바꿉니다. '기타' 는 이름이 아니라 비웁니다
   */
  const kindLabels = KINDS.map((k) => t(`geofence.kind.${k}`));
  const onKind = (k: GeofenceKind) => {
    setKind(k);
    const current = name.trim();
    if (current && !kindLabels.includes(current)) return;
    setName(k === 'other' ? '' : t(`geofence.kind.${k}`).slice(0, NAME_MAX));
  };

  const onSearch = async () => {
    Keyboard.dismiss();
    const found = query.trim() ? await searchPlace(query.trim()) : null;
    if (!found) {
      showToast(t('placePicker.notFound'));
      return;
    }
    moved.current = true;
    mapRef.current?.moveTo(found, 0.004);
    setCenter(found);
  };

  const changeAlert = (on: boolean) => {
    if (on && !canAlert) {
      showToast(alertLimit === 0 ? t('geofence.alertNotAllowed') : t('geofence.alertLimitReached', { limit: alertLimit }));
      return;
    }
    setAlertOn(on);
  };

  const draft = () =>
    center
      ? {
          // 2단계에서 고칠 알림 대상·시간은 저장된 값(없으면 기본)을 그대로 넘깁니다
          ...existing,
          id: existing?.id,
          name: name.trim(),
          address,
          center,
          radiusM,
          kind,
          enabled: alertOn,
          recipientFriendIds: existing?.recipientFriendIds ?? [],
        }
      : null;

  /** 다른 안심존과 겹치면 알려 줍니다 (막지는 않음, 4.16 업무 규칙) */
  const warnOverlap = () => {
    if (!center) return;
    const overlap = geofences.find((g) => g.id !== id && g.enabled && distanceM(g.center, center) < g.radiusM + radiusM);
    if (overlap) showToast(t('geofence.overlap', { name: overlap.name }));
  };

  /**
   * 한도에 걸렸는데 저장을 빠르게 여러 번 누르면 하나가 들어갔습니다 (12-07 대표).
   * isPending 은 다음 그리기 때에야 버튼을 끄므로, 그 사이 누른 것도 막도록 누른 순간 ref 로 막습니다.
   * 저장되면 팝업을 닫고 나갈 때까지 다시 보내지 않습니다. 한도는 서버도 줄을 세워 다시 확인합니다
   */
  const submitting = useRef(false);
  /** 새 장소인데 이미 한도만큼 있으면 보내지 않습니다 (정책을 받았을 때만 — 못 받았으면 서버 판단에 맡김) */
  const overLimit = () => {
    if (existing || !policy || geofences.length < placeLimit) return false;
    showToast(t('geofence.limitReachedUpgrade', { limit: placeLimit }));
    return true;
  };

  const onSave = () => {
    if (submitting.current) return;
    const next = draft();
    if (!next || overLimit()) return;
    submitting.current = true;
    warnOverlap();
    save.mutate(next, {
      onSuccess: () => setAdded({ name: next.name, address: next.address }),
      onError: () => {
        submitting.current = false;
      },
    });
  };

  // [다음] 을 빠르게 두 번 누르면 알림 화면이 두 겹 열려, 두 화면에서 각각 저장될 수 있었습니다
  const lastNext = useRef(0);
  const onNext = () => {
    if (Date.now() - lastNext.current < 1000) return;
    const next = draft();
    if (!next || overLimit()) return;
    lastNext.current = Date.now();
    warnOverlap();
    zoneDraft.set(next);
    router.push('/settings/geofences/alerts');
  };

  /**
   * 아래 시트를 끌어 올리고 내립니다 (12-07 대표: 시트가 눌러야만 열리고 끌리지 않아 지도를 볼 수 없음).
   * 처음에는 주소와 저장 버튼만 보이게 접어 두어 지도를 넓게 보이고, 위로 올리면 이름·종류·반경·알림 설정이 나옵니다.
   * 손잡이·주소 줄을 위아래로 끌면 따라오고, 놓으면 가까운 쪽(빠르게 튕기면 그 방향)으로 붙습니다. 누르면 전환.
   * 설정 영역 높이만큼 아래로 밀어 버튼 뒤(화면 밖)로 숨기는 방식이라, 움직임은 네이티브에서 돌아갑니다.
   */
  const [expanded, setExpanded] = useState(false);
  const [detailsH, setDetailsH] = useState(0);
  const [headerH, setHeaderH] = useState(0);
  const [footerH, setFooterH] = useState(0);
  // 0 = 접힘, 1 = 펼침
  const [progress] = useState(() => new Animated.Value(0));
  const progressNow = useRef(0);
  useEffect(() => {
    const sub = progress.addListener(({ value }) => (progressNow.current = value));
    return () => progress.removeListener(sub);
  }, [progress]);
  const snapSheet = (open: boolean) => {
    setExpanded(open);
    if (!open) Keyboard.dismiss();
    Animated.spring(progress, { toValue: open ? 1 : 0, useNativeDriver: true, bounciness: 0, speed: 16 }).start();
  };
  // PanResponder 는 한 번만 만들어지므로 최신 값은 ref 로 봅니다
  const sheetDrag = useRef({ detailsH, snapSheet });
  useEffect(() => {
    sheetDrag.current = { detailsH, snapSheet };
  });
  const dragStart = useRef(0);
  const [panResponder] = useState(() =>
    PanResponder.create({
      // 손잡이 안의 누르기(Pressable)는 살리고, 위아래로 끌 때만 가져옵니다
      onMoveShouldSetPanResponderCapture: (_e, g) => Math.abs(g.dy) > DRAG_START_PX && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderGrant: () => {
        dragStart.current = progressNow.current;
        // 움직이던 중이면 멈춘 자리에서 이어 끕니다
        progress.stopAnimation((value) => (dragStart.current = value));
      },
      onPanResponderMove: (_e, g) => {
        const h = sheetDrag.current.detailsH;
        if (h <= 0) return;
        progress.setValue(Math.min(1, Math.max(0, dragStart.current - g.dy / h)));
      },
      onPanResponderRelease: (_e, g) => {
        const open = g.vy < -FLING_VELOCITY ? true : g.vy > FLING_VELOCITY ? false : progressNow.current > 0.5;
        sheetDrag.current.snapSheet(open);
      },
      onPanResponderTerminate: () => sheetDrag.current.snapSheet(progressNow.current > 0.5),
      // 끄는 도중 지도가 가져가지 못하게
      onPanResponderTerminationRequest: () => false,
    }),
  );
  const sheetShift = progress.interpolate({ inputRange: [0, 1], outputRange: [detailsH, 0] });
  // 지도·핀은 접힌 시트 위 빈 곳을 기준으로 둡니다 (펼쳐도 지도 가운데가 바뀌어 장소가 옮겨지지 않게)
  const compactSpace = headerH && footerH ? headerH + footerH : COMPACT_SPACE_GUESS;

  return (
    <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <AppMapView
        ref={mapRef}
        initialCenter={existing?.center ?? picked ?? location ?? FALLBACK_CENTER}
        initialDelta={0.004}
        onCenterChange={onCenterChange}
        onUserGesture={() => {
          moved.current = true;
        }}
        padding={{ top: 0, right: 0, bottom: compactSpace, left: 0 }}
        // 반경을 지도에 바로 보여 줍니다 (4.16 안심존 원형 범위)
        circles={center ? [{ id: 'draft', center, radiusM, fillColor: 'rgba(124,109,103,0.18)', strokeColor: 'rgba(124,109,103,0.6)' }] : []}
      />
      <View style={[styles.pinWrap, { paddingBottom: compactSpace }]} pointerEvents="none">
        <View style={styles.pin}>
          {/* 알림을 켜면 안심존 방패 아이콘 (12-15 대표 피그마: 안심존과 장소 구분) */}
          <PlacePin label={name.trim() || t('geofence.name')} safe={alertOn} />
        </View>
      </View>

      <StatusBar style={mapIsDark ? 'light' : 'dark'} />

      <SafeAreaView edges={['top']} style={styles.top} pointerEvents="box-none">
        <View style={styles.titleRow}>
          <Pressable accessibilityRole="button" onPress={() => router.back()} hitSlop={8} style={styles.back}>
            <Ionicons name="chevron-back" size={26} color={overlay.text} />
          </Pressable>
          {/* 지도 글자 위에 겹치므로 지도 탭 지역명처럼 테두리 빛을 둡니다 */}
          <AppText
            variant="title1"
            color={overlay.text}
            numberOfLines={1}
            style={[styles.flex, { textShadowColor: mapIsDark ? 'rgba(0,0,0,0.7)' : 'rgba(255,255,255,0.9)', textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 6 }]}
          >
            {areaName ?? ''}
          </AppText>
        </View>
        <View style={styles.searchBar}>
          <Ionicons name="search" size={20} color={colors.textTertiary} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={onSearch}
            placeholder={t('placePicker.search')}
            placeholderTextColor={colors.textTertiary}
            returnKeyType="search"
            style={styles.searchInput}
          />
        </View>
      </SafeAreaView>

      <View style={styles.sheet} pointerEvents="box-none">
        <Animated.View
          style={[styles.sheetBody, { opacity: detailsH ? 1 : 0, transform: [{ translateY: sheetShift }] }]}
        >
          <View {...panResponder.panHandlers} onLayout={(e) => setHeaderH(e.nativeEvent.layout.height)} style={styles.sheetHeader}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(expanded ? 'geofence.collapseSettings' : 'geofence.expandSettings')}
              accessibilityState={{ expanded }}
              onPress={() => snapSheet(!expanded)}
              hitSlop={8}
              style={styles.grabberHit}
            >
              <View style={styles.grabber} />
            </Pressable>
            <Pressable onPress={() => snapSheet(!expanded)} style={styles.addressBlock}>
              <AppText variant="title4">{t('geofence.address')}</AppText>
              <AppText variant="label1" numberOfLines={2}>
                {address || t('placePicker.finding')}
              </AppText>
            </Pressable>
          </View>
          <View
            onLayout={(e) => setDetailsH(e.nativeEvent.layout.height)}
            style={styles.details}
            // 접혀 버튼 뒤에 숨은 동안은 화면 읽기가 건너뜁니다
            importantForAccessibility={expanded ? 'auto' : 'no-hide-descendants'}
            accessibilityElementsHidden={!expanded}
          >
            <TextField
              label={t('geofence.name')}
              placeholder={t('geofence.namePlaceholder')}
              value={name}
              onChangeText={setName}
              maxLength={NAME_MAX}
              showCount
            />
            <View style={styles.kindRow}>
              {KINDS.map((k) => (
                <Pressable key={k} accessibilityRole="radio" accessibilityState={{ selected: kind === k }} onPress={() => onKind(k)} hitSlop={4} style={[styles.kindChip, kind === k && styles.kindChipOn]}>
                  <AppText variant="label2" color={kind === k ? colors.white : colors.textSecondary}>
                    {t(`geofence.kind.${k}`)}
                  </AppText>
                </Pressable>
              ))}
            </View>
            <View>
              <View style={styles.radiusRow}>
                <AppText variant="label1" color={colors.textSecondary} style={styles.flex}>
                  {t('geofence.radius')}
                </AppText>
                <AppText variant="label1Bold">{radiusM >= 1000 ? `${radiusM / 1000}km` : `${radiusM}m`}</AppText>
              </View>
              <RadiusSlider value={radiusM} onChange={setRadiusM} />
            </View>
            <View style={styles.radiusRow}>
              <View style={styles.flex}>
                <AppText variant="label1" color={colors.textSecondary}>
                  {t('geofence.alertToggle')}
                </AppText>
                <AppText variant="caption" color={colors.textTertiary}>
                  {t(alertOn ? 'geofence.alertToggleOn' : 'geofence.alertToggleOff')}
                </AppText>
              </View>
              <Switch value={alertOn} onValueChange={changeAlert} accessibilityLabel={t('geofence.alertToggle')} />
            </View>
            {!existing ? (
              <AppText variant="caption" color={colors.textTertiary} align="center">
                {t('geofence.remainingShort', { remaining: Math.max(0, placeLimit - geofences.length) })}
              </AppText>
            ) : null}
          </View>
        </Animated.View>
        {/* 버튼은 시트를 접어도 늘 보이게 따로 둡니다 (접힌 설정 영역이 이 뒤로 숨음) */}
        <SafeAreaView edges={['bottom']} style={styles.footer} onLayout={(e) => setFooterH(e.nativeEvent.layout.height)}>
          <Button
            label={alertOn ? t('geofence.next') : t(existing ? 'geofence.save' : 'geofence.register')}
            variant="brownLight"
            size="lg"
            disabled={!name.trim() || !address || save.isPending || !!added}
            disabledHint={save.isPending || added ? undefined : !name.trim() ? t('geofence.needName') : t('geofence.needAddress')}
            // 이름 칸은 펼친 시트 안에 있으므로, 이름이 없어 못 누르면 펼쳐서 보여 줍니다
            onDisabledPress={!name.trim() && !expanded ? () => snapSheet(true) : undefined}
            onPress={alertOn ? onNext : onSave}
          />
        </SafeAreaView>
      </View>

      <Popup
        visible={!!added}
        title={t(`geofence.${savedKey}Title`, { name: added?.name })}
        message={t(`geofence.${savedKey}Message`, { name: added?.name, address: added?.address })}
        confirmLabel={t('common.confirm')}
        onConfirm={() => {
          setAdded(null);
          router.back();
        }}
      />
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles((colors) => ({
  container: { flex: 1, backgroundColor: '#ECEAE4' },
  flex: { flex: 1 },
  pinWrap: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  // 핀 끝이 좌표를 가리키도록 핀 높이만큼 위로
  pin: { marginBottom: PLACE_PIN_HEIGHT },
  top: { position: 'absolute', top: 0, left: 0, right: 0, paddingHorizontal: layout.screenPadding, gap: 16 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingTop: 12 },
  back: { marginLeft: -8 },
  searchBar: {
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    borderRadius: radius.full,
    backgroundColor: withAlpha(colors.background, 0.92),
  },
  searchInput: { flex: 1, ...typography.label1, color: colors.text, paddingVertical: 0 },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  sheetBody: {
    paddingHorizontal: layout.screenPadding,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    backgroundColor: colors.surface,
  },
  // 접었을 때 주소 아래 여백까지 손잡이 영역 (끌기·누르기)
  sheetHeader: { paddingBottom: 14 },
  grabberHit: { alignSelf: 'stretch', alignItems: 'center', paddingTop: 12, paddingBottom: 14 },
  grabber: { width: 58, height: 4, borderRadius: 2, backgroundColor: '#B9B9B9' },
  details: { gap: 14, paddingBottom: 14 },
  // 접힌 설정 영역이 이 뒤로 숨으므로 바탕을 꼭 칠합니다
  footer: { paddingHorizontal: layout.screenPadding, paddingBottom: 16, backgroundColor: colors.surface },
  addressBlock: { gap: 6 },
  radiusRow: { flexDirection: 'row', alignItems: 'center' },
  kindRow: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  kindChip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: radius.full, backgroundColor: colors.surfaceStrong },
  kindChipOn: { backgroundColor: colors.brown },
}));
