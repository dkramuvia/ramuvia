import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Pressable, View } from 'react-native';

import { AppText, Button, Screen } from '@/components/ui';
import { engine, useEngineStatus } from '@/features/location/engine';
import { makeStyles, radius, useColors } from '@/theme';
import { formatDateTime } from '@/utils/time';
import { showToast } from '@/utils/toast';
import type { EngineChecks, EngineSettingsKind } from '../../../modules/ramupin-gps';

type CheckKey =
  | 'locationAlways'
  | 'precise'
  | 'locationServices'
  | 'googleAccuracy'
  | 'wifi'
  | 'bluetooth'
  | 'activity'
  | 'battery'
  | 'backgroundRestricted'
  | 'powerSaving'
  | 'notifications';

interface CheckItem {
  key: CheckKey;
  ok: boolean;
  /** 꼭 필요하지 않고 있으면 더 정확해지는 항목 (노란색) */
  optional?: boolean;
  /** 고치러 가는 곳. 'accuracy' 는 앱 안에서 바로 켜는 창 */
  fix: EngineSettingsKind | 'accuracy';
}

/** 점검 결과를 화면 항목으로 (위치수집 설계서 v1.0 15장) */
function toItems(c: EngineChecks): CheckItem[] {
  const items: CheckItem[] = [
    { key: 'locationAlways', ok: c.locationAlways, fix: 'app' },
    { key: 'precise', ok: c.precise, fix: 'app' },
    { key: 'locationServices', ok: c.locationServices, fix: 'location' },
    { key: 'googleAccuracy', ok: c.googleAccuracy, fix: 'accuracy' },
    // Wi-Fi 가 꺼져 있어도 'Wi-Fi 검색 항상 허용' 이 켜져 있으면 실내 위치가 잡힙니다
    { key: 'wifi', ok: c.wifi || c.wifiScanAlways, optional: true, fix: 'wifi' },
    { key: 'activity', ok: c.activity, fix: 'app' },
    { key: 'battery', ok: c.batteryOptimizationIgnored, fix: 'battery' },
    { key: 'backgroundRestricted', ok: !c.backgroundRestricted, fix: 'app' },
    { key: 'powerSaving', ok: !c.powerSaving, optional: true, fix: 'powerSaving' },
    { key: 'notifications', ok: c.notifications, fix: 'notifications' },
  ];
  if (c.bluetooth !== null) items.splice(5, 0, { key: 'bluetooth', ok: c.bluetooth, optional: true, fix: 'bluetooth' });
  return items;
}

/** 제조사마다 앱을 재우는 설정이 따로 있습니다. 안내 문구가 있는 제조사만 */
const MAKER_TIPS = ['samsung', 'xiaomi', 'huawei', 'oppo', 'vivo', 'oneplus'];

/**
 * 위치 상태 점검 (위치수집 설계서 v1.0 15장, 12-09).
 * 위치가 친구에게 제때 가지 않는 원인(권한·절전·위치 정확도 등)을 한눈에 보여 주고, 누르면 고치는 곳으로 보냅니다.
 * 위에는 지금 엔진 상태(머무는 중·이동 중·실시간, 보낼 위치 개수, 마지막 전송)를 함께 보여 줍니다.
 */
export default function LocationCheckScreen() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const status = useEngineStatus();
  const [checks, setChecks] = useState<EngineChecks | null>(null);

  const refresh = useCallback(async () => {
    if (!engine) return;
    try {
      setChecks(await engine.engineChecks());
    } catch {
      setChecks(null);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );
  // 설정에서 고치고 돌아오면 다시 점검합니다
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => state === 'active' && void refresh());
    return () => sub.remove();
  }, [refresh]);

  if (!engine) {
    return (
      <Screen title={t('screens.locationCheck')} tab="map" contentStyle={styles.content}>
        <AppText variant="body2" color={colors.textSecondary}>
          {t('locationCheck.unavailable')}
        </AppText>
      </Screen>
    );
  }

  const items = checks ? toItems(checks) : [];
  const problems = items.filter((i) => !i.ok && !i.optional).length;

  const fix = async (item: CheckItem) => {
    if (item.fix === 'accuracy') {
      const ok = await engine!.engineResolveAccuracy().catch(() => false);
      if (!ok) engine!.engineOpenSettings('location');
    } else if (!engine!.engineOpenSettings(item.fix)) {
      showToast(t('locationCheck.openFailed'));
    }
    void refresh();
  };

  const maker = checks?.manufacturer.toLowerCase() ?? '';
  const makerTip = MAKER_TIPS.find((m) => maker.includes(m));

  return (
    <Screen title={t('screens.locationCheck')} tab="map" contentStyle={styles.content}>
      <View style={styles.card}>
        <AppText variant="title4">{t('locationCheck.engineTitle')}</AppText>
        <Row label={t('locationCheck.state')} value={status ? stateText(t, status.enabled, status.paused, status.state, status.live) : '-'} />
        {status?.state === 'MOVING' ? <Row label={t('locationCheck.motion')} value={t(`locationCheck.motions.${status.motion}`, { defaultValue: status.motion })} /> : null}
        {status?.stationarySince && status.state === 'STATIONARY' ? (
          <Row label={t('locationCheck.since')} value={formatDateTime(new Date(status.stationarySince).toISOString())} />
        ) : null}
        <Row label={t('locationCheck.queued')} value={status ? t('locationSettings.queuedCount', { count: status.queued }) : '-'} />
        <Row
          label={t('locationCheck.lastUpload')}
          value={status?.lastUploadAt ? formatDateTime(new Date(status.lastUploadAt).toISOString(), { seconds: true }) : '-'}
        />
        {status?.lastUploadError ? <Row label={t('locationCheck.lastError')} value={status.lastUploadError} /> : null}
        {status?.tokenRejected ? (
          <AppText variant="label2" color={colors.danger}>
            {t('locationCheck.tokenRejected')}
          </AppText>
        ) : null}
      </View>

      <View style={styles.card}>
        <View style={styles.summary}>
          <AppText variant="title4">{t('locationCheck.checksTitle')}</AppText>
          {checks ? (
            <AppText variant="body2Bold" color={problems ? colors.danger : colors.battery}>
              {problems ? t('locationCheck.problems', { count: problems }) : t('locationCheck.allGood')}
            </AppText>
          ) : null}
        </View>
        {items.map((item) => {
          const tone = item.ok ? colors.battery : item.optional ? '#FDB812' : colors.danger;
          return (
            <Pressable key={item.key} style={styles.item} disabled={item.ok} onPress={() => void fix(item)}>
              <Ionicons name={item.ok ? 'checkmark-circle' : item.optional ? 'alert-circle' : 'close-circle'} size={22} color={tone} />
              <View style={styles.itemText}>
                <AppText variant="body2Bold">{t(`locationCheck.items.${item.key}`)}</AppText>
                {!item.ok ? (
                  <AppText variant="label2" color={colors.textMuted}>
                    {t(`locationCheck.hints.${item.key}`)}
                  </AppText>
                ) : null}
              </View>
              {!item.ok ? (
                <AppText variant="label2" color={colors.primary}>
                  {t('locationCheck.fix')}
                </AppText>
              ) : null}
            </Pressable>
          );
        })}
        {makerTip ? (
          <AppText variant="label2" color={colors.textMuted}>
            {t(`locationCheck.makers.${makerTip}`)}
          </AppText>
        ) : null}
      </View>

      <Button label={t('locationCheck.recheck')} variant="soft" onPress={() => void refresh()} />
      <Button label={t('locationCheck.openLog')} variant="white" onPress={() => router.push('/settings/location-log')} />
    </Screen>
  );
}

function stateText(t: (key: string) => string, enabled: boolean, paused: boolean, state: string, live: boolean) {
  if (!enabled) return t('locationCheck.states.OFF');
  if (paused) return t('locationCheck.states.PAUSED');
  const base = t(`locationCheck.states.${state}`);
  return live ? `${t('locationCheck.states.LIVE')} · ${base}` : base;
}

function Row({ label, value }: { label: string; value: string }) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View style={styles.row}>
      <AppText variant="body2" color={colors.textSecondary}>
        {label}
      </AppText>
      <AppText variant="body2Bold" style={styles.rowValue} numberOfLines={2}>
        {value}
      </AppText>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  content: { gap: 16 },
  card: { gap: 12, padding: 16, borderRadius: radius.sm, backgroundColor: colors.surfaceStrong },
  summary: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  rowValue: { flexShrink: 1, textAlign: 'right' },
  item: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36 },
  itemText: { flex: 1, gap: 2 },
}));
