import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Share, View } from 'react-native';

import { AppText, Button, Screen } from '@/components/ui';
import { engine, engineStatus } from '@/features/location/engine';
import { makeStyles, radius, useColors } from '@/theme';
import { showToast } from '@/utils/toast';

/**
 * 위치 엔진 기록 (위치수집 설계서 v1.0 17장 디버그 로그, 12-09).
 * 폰 안에서 상태가 어떻게 바뀌었는지(머묾 → 이동 확인 → 이동 중 …), 언제 보냈는지를 최근 300줄까지 보여 줍니다.
 * 테스트 중 '왜 안 갔지?' 를 볼 때 쓰고, 공유하기로 개발자에게 보낼 수 있습니다. 위치 좌표는 적지 않습니다
 */
export default function LocationLogScreen() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const [lines, setLines] = useState<string[]>([]);

  const refresh = useCallback(() => {
    try {
      // 최신 줄이 위로
      setLines([...(engine?.engineLog() ?? [])].reverse());
    } catch {
      setLines([]);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );

  const status = engineStatus();
  const header = status
    ? `state=${status.state} motion=${status.motion} live=${status.live} queued=${status.queued} enabled=${status.enabled} paused=${status.paused}`
    : '-';

  return (
    <Screen title={t('screens.locationLog')} tab="map" contentStyle={styles.content}>
      <AppText variant="label2" color={colors.textMuted}>
        {header}
      </AppText>
      <View style={styles.buttons}>
        <Button label={t('locationLog.refresh')} variant="soft" size="sm" onPress={refresh} />
        <Button
          label={t('locationLog.sendNow')}
          variant="soft"
          size="sm"
          onPress={() => {
            engine?.engineFlush();
            showToast(t('locationLog.flushed'));
            setTimeout(refresh, 1500);
          }}
        />
        <Button
          label={t('locationLog.share')}
          variant="soft"
          size="sm"
          onPress={() => void Share.share({ message: [header, ...lines].join('\n') }).catch(() => undefined)}
        />
        <Button
          label={t('locationLog.clear')}
          variant="white"
          size="sm"
          onPress={() => {
            engine?.engineClearLog();
            refresh();
          }}
        />
      </View>
      <View style={styles.log}>
        {lines.length === 0 ? (
          <AppText variant="body2" color={colors.textMuted}>
            {t('locationLog.empty')}
          </AppText>
        ) : (
          lines.map((line, i) => (
            <AppText key={`${i}:${line}`} variant="label2" style={styles.line}>
              {line}
            </AppText>
          ))
        )}
      </View>
    </Screen>
  );
}

const useStyles = makeStyles((colors) => ({
  content: { gap: 12 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  log: { gap: 4, padding: 12, borderRadius: radius.sm, backgroundColor: colors.surfaceStrong },
  line: { fontFamily: 'monospace' },
}));
