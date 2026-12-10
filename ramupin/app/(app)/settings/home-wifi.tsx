import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, View } from 'react-native';

import { AppText, Button, Popup, Screen } from '@/components/ui';
import { engine, useEngineStatus } from '@/features/location/engine';
import { makeStyles, radius, useColors } from '@/theme';
import { showToast } from '@/utils/toast';

type Wifi = { ssid: string | null; bssid: string | null } | null;
type Home = ReturnType<NonNullable<typeof engine>['engineHomeWifi']>;

/** 등록할 때 위치 정확도가 이보다 나쁘면 다시 재 달라고 합니다 (m) */
const MAX_ACCURACY_M = 60;

/**
 * 집 Wi-Fi 등록 (위치수집 설계서 6장, 20장 Q8 — 12-10 대표 결정 '1차 포함').
 *
 * 집에서 지금 연결된 Wi-Fi 를 집으로 등록하면, 그 Wi-Fi 에 연결돼 있는 동안은 '집에 있음' 으로 확정합니다.
 * 실내에서 GPS 가 흔들려 집 근처를 돌아다니는 것처럼 보이는 일이 줄고, GPS 를 켜지 않아 배터리도 아낍니다.
 * Wi-Fi 정보는 이 폰에만 저장하고 서버로 보내지 않습니다.
 */
export default function HomeWifiScreen() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const status = useEngineStatus();
  const [wifi, setWifi] = useState<Wifi>(null);
  const [home, setHome] = useState<Home>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const refresh = useCallback(() => {
    if (!engine) return;
    try {
      setWifi(engine.engineWifiInfo());
      setHome(engine.engineHomeWifi());
    } catch {
      setWifi(null);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );
  // Wi-Fi 를 바꾸고 돌아오면 다시 읽습니다
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => state === 'active' && refresh());
    const timer = setInterval(refresh, 10_000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [refresh]);

  if (!engine) {
    return (
      <Screen title={t('screens.homeWifi')} tab="map" contentStyle={styles.content}>
        <AppText variant="body2" color={colors.textSecondary}>
          {t('homeWifi.unavailable')}
        </AppText>
      </Screen>
    );
  }

  const connected = !!wifi?.bssid;
  const isHomeNow = !!home && !!wifi?.bssid && home.bssids.includes(wifi.bssid.toLowerCase());

  /** 지금 Wi-Fi 를 집으로 (처음 등록 또는 다른 집으로 바꿈) */
  const register = async () => {
    if (!wifi?.bssid) return;
    setBusy(true);
    try {
      const fix = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest });
      const accuracy = fix.coords.accuracy ?? 999;
      if (accuracy > MAX_ACCURACY_M) {
        showToast(t('homeWifi.poorAccuracy', { meters: Math.round(accuracy) }));
        return;
      }
      engine!.engineSetHomeWifi({
        ssid: wifi.ssid,
        bssid: wifi.bssid,
        latitude: fix.coords.latitude,
        longitude: fix.coords.longitude,
        accuracy,
      });
      showToast(t('homeWifi.registered'));
    } catch {
      showToast(t('homeWifi.locationFailed'));
    } finally {
      setBusy(false);
      refresh();
    }
  };

  /** 같은 집의 다른 공유기(2.4G·5G·메시)를 더함 */
  const addSameHome = () => {
    if (!wifi?.bssid) return;
    engine!.engineSetHomeWifi({ ssid: wifi.ssid, bssid: wifi.bssid, add: true });
    showToast(t('homeWifi.added'));
    refresh();
  };

  return (
    <Screen title={t('screens.homeWifi')} tab="map" contentStyle={styles.content}>
      <AppText variant="body2" color={colors.textSecondary}>
        {t('homeWifi.description')}
      </AppText>

      <View style={styles.card}>
        <AppText variant="title4">{t('homeWifi.registeredTitle')}</AppText>
        {home ? (
          <>
            <View style={styles.row}>
              <Ionicons name="home-outline" size={20} color={colors.primary} />
              <AppText variant="body2Bold" style={styles.flex}>
                {home.ssid ?? t('homeWifi.noName')}
              </AppText>
              {status?.atHome ? (
                <AppText variant="label2Bold" color={colors.battery}>
                  {t('homeWifi.atHome')}
                </AppText>
              ) : null}
            </View>
            <AppText variant="label2" color={colors.textMuted}>
              {t('homeWifi.routerCount', { count: home.bssids.length })}
            </AppText>
          </>
        ) : (
          <AppText variant="body2" color={colors.textMuted}>
            {t('homeWifi.none')}
          </AppText>
        )}
      </View>

      <View style={styles.card}>
        <AppText variant="title4">{t('homeWifi.currentTitle')}</AppText>
        <View style={styles.row}>
          <Ionicons name={connected ? 'wifi' : 'wifi-outline'} size={20} color={connected ? colors.battery : colors.textMuted} />
          <AppText variant="body2Bold" style={styles.flex}>
            {connected ? (wifi?.ssid ?? t('homeWifi.noName')) : t('homeWifi.notConnected')}
          </AppText>
        </View>
        {!connected ? (
          <AppText variant="label2" color={colors.textMuted}>
            {t('homeWifi.notConnectedHint')}
          </AppText>
        ) : null}
      </View>

      {connected && !isHomeNow ? (
        <Button label={home ? t('homeWifi.replace') : t('homeWifi.register')} disabled={busy} onPress={() => void register()} />
      ) : null}
      {connected && home && !isHomeNow ? <Button label={t('homeWifi.addSameHome')} variant="soft" onPress={addSameHome} /> : null}
      {home ? <Button label={t('homeWifi.delete')} variant="white" onPress={() => setConfirmDelete(true)} /> : null}

      <Popup
        visible={confirmDelete}
        title={t('homeWifi.deleteTitle')}
        message={t('homeWifi.deleteMessage')}
        confirmLabel={t('homeWifi.delete')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          setConfirmDelete(false);
          engine!.engineSetHomeWifi(null);
          refresh();
        }}
        onCancel={() => setConfirmDelete(false)}
        onDismiss={() => setConfirmDelete(false)}
      />
    </Screen>
  );
}

const useStyles = makeStyles((colors) => ({
  content: { gap: 16 },
  card: { gap: 10, padding: 16, borderRadius: radius.sm, backgroundColor: colors.surfaceStrong },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  flex: { flex: 1 },
}));
