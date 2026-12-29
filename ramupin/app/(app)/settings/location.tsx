import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Linking, View } from 'react-native';

import { AppText, Button, Popup, Screen, ToggleRow } from '@/components/ui';
import {
  isBackgroundTrackingOn,
  startBackgroundTracking,
  stopBackgroundTracking,
} from '@/features/location/backgroundTask';
import { engine, usesEngine, useEngineStatus } from '@/features/location/engine';
import { outboxStats, flushLocationOutbox, type OutboxStats } from '@/features/location/uploader';
import { makeStyles, radius, useColors } from '@/theme';
import { showToast } from '@/utils/toast';
import { formatDateTime } from '@/utils/time';

/**
 * 위치 수집 설정 (WBS 2.4, 4.3).
 * 기획에는 없는 화면이지만, "항상 허용" 권한을 쓰려면 Play 정책상 사용자가 끄고 켤 수 있어야 합니다.
 * 아래 수집 현황은 배터리·전송 확인용입니다 (2단계 PoC).
 */
export default function LocationSettingsScreen() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stats, setStats] = useState<OutboxStats | null>(null);
  // 새 위치 엔진(안드로이드)이면 보낼 위치는 엔진 대기열에 있습니다 (설계서 v1.0, 12-09)
  const engineStatus = useEngineStatus();
  const engineOn = usesEngine();

  const refresh = useCallback(async () => {
    setOn(await isBackgroundTrackingOn());
    setStats(await outboxStats());
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  // 화면을 열어둔 채 확인할 때도 현황이 갱신되도록
  useEffect(() => {
    const timer = setInterval(() => void refresh(), 5000);
    const sub = AppState.addEventListener('change', (state) => state === 'active' && void refresh());
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [refresh]);

  // Play 정책: "항상 허용"을 묻기 전에 무엇을 위해 쓰는지 앱 안에서 먼저 알려야 합니다 (사전 고지)
  const [disclosure, setDisclosure] = useState(false);

  const toggle = async (next: boolean) => {
    if (next && !on) {
      setDisclosure(true);
      return;
    }
    await apply(next);
  };

  const apply = async (next: boolean) => {
    setBusy(true);
    try {
      if (!next) {
        await stopBackgroundTracking();
        showToast(t('locationSettings.stopped'));
      } else {
        const result = await startBackgroundTracking();
        if (result === 'need-foreground') showToast(t('locationSettings.needForeground'));
        else if (result === 'need-background') {
          // 안드로이드는 "항상 허용"을 앱 안에서 다시 물어볼 수 없어 설정 화면으로 보냅니다
          showToast(t('locationSettings.needBackground'));
          Linking.openSettings();
        } else if (result === 'error') showToast(t('locationSettings.startFailed'));
        else showToast(t('locationSettings.started'));
      }
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  return (
    <Screen title={t('screens.locationSettings')} tab="map" contentStyle={styles.content}>
      <ToggleRow
        title={t('locationSettings.background')}
        description={t('locationSettings.backgroundDesc')}
        value={on}
        onValueChange={(next) => !busy && void toggle(next)}
      />

      <Popup
        visible={disclosure}
        title={t('locationSettings.disclosureTitle')}
        message={t('locationSettings.disclosureMessage')}
        confirmLabel={t('common.allow')}
        cancelLabel={t('common.later')}
        onConfirm={() => {
          setDisclosure(false);
          void apply(true);
        }}
        onCancel={() => setDisclosure(false)}
        onDismiss={() => setDisclosure(false)}
      />

      <View style={styles.card}>
        <AppText variant="title4">{t('locationSettings.status')}</AppText>
        {/* 대표 리포트 48: 수집 주기는 서버 설정값이라 사용자에게 보이지 않게 뺐습니다 */}
        {engineOn ? (
          <>
            <Row
              label={t('locationSettings.queued')}
              value={engineStatus ? t('locationSettings.queuedCount', { count: engineStatus.queued }) : '-'}
            />
            <Row
              label={t('locationCheck.lastUpload')}
              value={engineStatus?.lastUploadAt ? timeText(new Date(engineStatus.lastUploadAt).toISOString()) : '-'}
            />
          </>
        ) : (
          <>
            <Row label={t('locationSettings.queued')} value={stats ? t('locationSettings.queuedCount', { count: stats.count }) : '-'} />
            <Row label={t('locationSettings.oldest')} value={stats?.oldest ? timeText(stats.oldest) : '-'} />
            <Row label={t('locationSettings.newest')} value={stats?.newest ? timeText(stats.newest) : '-'} />
          </>
        )}
        <AppText variant="label2" color={colors.textMuted}>
          {t('locationSettings.statusDesc')}
        </AppText>
        <Button
          label={t('locationSettings.sendNow')}
          variant="soft"
          onPress={async () => {
            // 대기열이 비었으면 "전송했습니다" 가 아니라 보낼 것이 없다고 (12-04 A32 리포트 O-01)
            if (engineOn) {
              engine?.engineFlush();
              showToast(t('locationSettings.sent'));
              return;
            }
            const before = await outboxStats();
            if (before.count === 0) {
              setStats(before);
              showToast(t('locationSettings.nothingToSend'));
              return;
            }
            await flushLocationOutbox();
            await refresh();
            showToast(t('locationSettings.sent'));
          }}
        />
      </View>

      {engineOn ? (
        <>
          <Button label={t('locationCheck.open')} variant="primary" onPress={() => router.push('/settings/location-check')} />
          <Button label={t('homeWifi.open')} variant="soft" onPress={() => router.push('/settings/home-wifi')} />
          {/* 12-15 대표 피그마 (13191:6147): 집 Wi-Fi 등록이 무엇인지 애매했습니다. 버튼 아래에 한 줄로 알려 줍니다 */}
          <AppText variant="label1" color={colors.textTertiary} align="center">
            {t('homeWifi.openHint')}
          </AppText>
        </>
      ) : null}
    </Screen>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View style={styles.row}>
      <AppText variant="body2" color={colors.textSecondary}>
        {label}
      </AppText>
      <AppText variant="body2Bold">{value}</AppText>
    </View>
  );
}

const timeText = (iso: string) => formatDateTime(iso, { seconds: true });

const useStyles = makeStyles((colors) => ({
  content: { gap: 16 },
  card: { gap: 10, padding: 16, borderRadius: radius.sm, backgroundColor: colors.surfaceStrong },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
}));
