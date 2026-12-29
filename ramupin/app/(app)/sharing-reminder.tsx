import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { friendsApi } from '@/api/endpoints/friends';
import { AppText, Avatar, Button, Header, Popup, QueryState } from '@/components/ui';
import { friendKeys } from '@/features/friends/queries';
import { fetchSharingOverview, markSharingReminderShown, type SharingViewer } from '@/features/safety/sharingReminder';
import { makeStyles, radius, useColors, withAlpha } from '@/theme';
import { formatDate, formatRelativeTime } from '@/utils/time';
import { showToast } from '@/utils/toast';

/**
 * 위치 공유 중 알림 (스토킹 방지, 보완 화면 설계 4.12, 피그마 v2.4 1015:47250).
 * 30일마다, 그리고 새 공유가 시작된 다음 날 자동으로 뜹니다 (features/safety/sharingReminder.ts).
 * 개인정보 센터에서 직접 열 수도 있습니다.
 *
 * - 조회가 갑자기 많은 사람은 노란색으로 강조합니다 ("하루 42회 확인")
 * - [멈추기]는 그 친구를 "비공개" 로 바로 바꿉니다 (친구 관계는 유지, 상대에게 알림 없음)
 */
export default function SharingReminderScreen() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data: viewers = [], isLoading, isError, refetch } = useQuery({ queryKey: ['sharing-overview'], queryFn: fetchSharingOverview });
  const [stopped, setStopped] = useState<string[]>([]);
  const [guide, setGuide] = useState(false);

  const visible = viewers.filter((v) => !stopped.includes(v.id));

  const stop = async (viewer: SharingViewer) => {
    try {
      // 공유를 멈춤 = 이 친구에게 "비공개" (위치·상태·경로·배터리 모두 끔)
      await friendsApi.saveShareSetting({ friendId: viewer.id, locationLevel: 'hidden', showStatus: false, shareRoute: false, shareBattery: false });
      setStopped([...stopped, viewer.id]);
      void queryClient.invalidateQueries({ queryKey: friendKeys.list, exact: true });
      showToast(t('sharingReminder.stopped', { name: viewer.nickname }));
    } catch {
      showToast(t('common.requestFailed'));
    }
  };

  const close = () => {
    void markSharingReminderShown();
    if (router.canGoBack()) router.back();
    else router.replace('/map');
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* 12-15 대표 피그마 (13191:6186): 습관처럼 위쪽 뒤로가기를 찾는데 없었습니다. 뒤로가기는 [모두 괜찮아요]와 같이 닫습니다 */}
      <Header title={t('settingsHome.watchers')} showBack onBack={close} />
      <View style={styles.body}>
        <AppText variant="title2">{t('sharingReminder.title', { count: visible.length })}</AppText>
        <AppText variant="body2" color={colors.textSecondary}>
          {t('sharingReminder.subtitle')}
        </AppText>

        {isLoading || isError ? <QueryState loading={isLoading} error={isError} onRetry={() => void refetch()} /> : null}

        <View style={styles.list}>
          {visible.map((v) => (
            <View key={v.id} style={[styles.row, v.unusual && styles.rowUnusual]}>
              <Avatar name={v.nickname} imageUrl={v.avatarUrl ?? undefined} size={36} />
              <View style={styles.flex}>
                <AppText variant="body2Bold">{v.nickname}</AppText>
                <AppText variant="caption" color={v.unusual ? colors.sos : colors.textTertiary}>
                  {[
                    t(`friendShare.${v.level}`),
                    t('sharingReminder.since', { date: formatDate(v.sharingSince, 'yearMonth') }),
                    v.unusual
                      ? t('sharingReminder.viewsToday', { count: v.viewsToday })
                      : v.lastViewedAt
                        ? t('sharingReminder.lastViewed', { time: formatRelativeTime(v.lastViewedAt) })
                        : t('sharingReminder.notViewed'),
                  ].join(' · ')}
                </AppText>
              </View>
              <Button label={t('sharingReminder.stop')} size="xs" variant={v.unusual ? 'danger' : 'neutral'} onPress={() => void stop(v)} />
            </View>
          ))}
        </View>

        <AppText variant="caption" color={colors.textTertiary}>
          {t('sharingReminder.note')}
        </AppText>
        {/* 피그마 v3.1 (7109:21718): 모르는 사람이면 친구 삭제로 바로 갑니다 */}
        <Pressable accessibilityRole="link" onPress={() => router.push('/settings/friends')} hitSlop={8} style={styles.link}>
          <AppText variant="caption" color={colors.primary}>
            {t('sharingReminder.deleteFriend')}
          </AppText>
        </Pressable>
      </View>

      <View style={styles.actions}>
        <Button label={t('sharingReminder.allOk')} variant="brown" size="lg" onPress={close} />
        <Pressable accessibilityRole="link" onPress={() => setGuide(true)} hitSlop={8} style={styles.link}>
          <AppText variant="label1Bold" color={colors.primary}>
            {t('sharingReminder.help')}
          </AppText>
        </Pressable>
      </View>

      <Popup visible={guide} title={t('report.guideTitle')} message={t('report.guideMessage')} confirmLabel={t('common.confirm')} onConfirm={() => setGuide(false)} />
    </SafeAreaView>
  );
}

const useStyles = makeStyles((colors) => ({
  container: { flex: 1, backgroundColor: colors.background },
  body: { flex: 1, gap: 14, paddingTop: 8, paddingHorizontal: 20 },
  flex: { flex: 1 },
  list: { gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: radius.md, backgroundColor: colors.surface },
  rowUnusual: { backgroundColor: withAlpha('#FFC700', 0.22) },
  actions: { gap: 20, paddingBottom: 24, paddingHorizontal: 20 },
  link: { alignSelf: 'center', paddingVertical: 4 },
}));
