import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText, Avatar, BatteryBadge, Button, MenuItem, QueryState, Screen, ShareLevelIcon, ToggleRow } from '@/components/ui';
import { useFriends, useSaveShareSetting, useShareSetting } from '@/features/friends/queries';
import { ReportSheet, type ReportTarget } from '@/features/safety/ReportSheet';
import { applyShareLevel, isToggleLocked } from '@/features/sharing/shareRules';
import { makeStyles, radius, useColors } from '@/theme';
import type { FriendShareSetting, LocationShareLevel } from '@/types/models';
import { showToast } from '@/utils/toast';

const LEVELS: LocationShareLevel[] = ['exact', 'blurred', 'hidden'];

/** 피그마: 친구별 상세 공유 (정확 283:33373 / 흐림 363:15493 / 비공개 363:15627) */
export default function FriendShareScreen() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const { friendId, from } = useLocalSearchParams<{ friendId: string; from?: string }>();
  const { data: friends = [] } = useFriends();
  const friend = friends.find((f) => f.id === friendId);
  const { data: saved, isLoading, isError, refetch } = useShareSetting(friendId);
  const save = useSaveShareSetting();

  const [draft, setDraft] = useState<FriendShareSetting | null>(null);
  const [reporting, setReporting] = useState<ReportTarget | null>(null);
  useEffect(() => {
    if (saved) setDraft(saved);
  }, [saved]);

  const setToggle = (field: 'showStatus' | 'shareRoute' | 'shareBattery', value: boolean) =>
    setDraft((d) => (d ? { ...d, [field]: value } : d));

  const onSave = () => {
    if (!draft) return;
    save.mutate(draft, {
      onSuccess: () => {
        showToast(t('friendShare.saved'));
        router.back();
      },
    });
  };

  return (
    <Screen
      title={t('screens.friendShare')}
      // 사람들 탭에서 들어왔으면 아래 탭도 사람들 (대표 리포트 64)
      tab={from === 'people' ? 'people' : 'map'}
      footer={<Button label={t('friendShare.save')} size="sm" disabled={!draft || save.isPending} onPress={onSave} />}
    >
      {isLoading || isError || !draft ? (
        <QueryState loading={isLoading} error={isError} onRetry={() => void refetch()} />
      ) : (
        <View style={styles.body}>
          <View style={styles.profile}>
            <Avatar name={friend?.nickname ?? ''} imageUrl={friend?.avatarUrl} size={60} />
            <View style={styles.nameRow}>
              <AppText variant="listTitle">{friend?.nickname}</AppText>
              {friend?.isOnline ? <View style={styles.onlineDot} /> : null}
            </View>
            {/*
              12-15 대표 피그마: 이름 아래에 친구 ID 도 보여 줍니다. 다른 친구에게 'ID 로 추가' 를 알려 줄 때
              이 친구의 ID 를 볼 곳이 없었습니다. 누르면 복사됩니다
            */}
            {friend?.publicId ? (
              <Pressable
                accessibilityRole="button"
                hitSlop={8}
                onPress={async () => {
                  await Clipboard.setStringAsync(friend.publicId!);
                  showToast(t('friendAdd.copied'));
                }}
              >
                <AppText variant="caption" color={colors.textTertiary}>
                  ID:{friend.publicId}
                </AppText>
              </Pressable>
            ) : null}
          </View>

          <View style={styles.section}>
            <AppText variant="label1" color={colors.textLabel}>
              {t('friendShare.locationLevel')}
            </AppText>
            <View style={styles.levels}>
              {LEVELS.map((level) => {
                const selected = draft.locationLevel === level;
                return (
                  <Pressable
                    key={level}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    onPress={() => setDraft(applyShareLevel(draft, level))}
                    style={styles.level}
                  >
                    <View style={[styles.levelIcon, selected && styles.levelIconSelected]}>
                      <ShareLevelIcon level={level} />
                    </View>
                    <AppText variant="headline">{t(`friendShare.${level}`)}</AppText>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={styles.section}>
            <AppText variant="label1" color={colors.textLabel}>
              {t('friendShare.scope')}
            </AppText>
            <View style={styles.toggles}>
              <ToggleRow
                icon={<Ionicons name="heart-sharp" size={20} color={colors.textStrong} />}
                iconBackground="#FFD1ED"
                title={t('friendShare.showStatus')}
                description={t('friendShare.showStatusDesc')}
                value={draft.showStatus}
                disabled={isToggleLocked(draft.locationLevel, 'showStatus')}
                onValueChange={(v) => setToggle('showStatus', v)}
              />
              <ToggleRow
                icon={<Ionicons name="git-compare-outline" size={20} color={colors.textStrong} />}
                iconBackground="#94FFA9"
                title={t('friendShare.shareRoute')}
                description={t('friendShare.shareRouteDesc')}
                value={draft.shareRoute}
                disabled={isToggleLocked(draft.locationLevel, 'shareRoute')}
                onValueChange={(v) => setToggle('shareRoute', v)}
              />
              <ToggleRow
                icon={<BatteryBadge level={80} showLabel={false} />}
                iconBackground="#EEEE54"
                title={t('friendShare.shareBattery')}
                description={t('friendShare.shareBatteryDesc')}
                value={draft.shareBattery}
                disabled={isToggleLocked(draft.locationLevel, 'shareBattery')}
                onValueChange={(v) => setToggle('shareBattery', v)}
              />
            </View>

            {/* 이 친구의 어떤 소식을 받을지는 따로 정합니다 (피그마 2026-09-28) */}
            <MenuItem label={t('friendShare.alerts')} onPress={() => router.push(`/settings/friend-alerts/${friendId}`)} />
            {/* 친구 프로필 › 차단 (보완 4.11) */}
            <MenuItem
              label={t('friendRequestDetail.blockAndReport')}
              color={colors.danger}
              onPress={() => friend && setReporting({ userId: friend.id, nickname: friend.nickname, kind: 'profile' })}
            />
          </View>
        </View>
      )}
      <ReportSheet target={reporting} onClose={() => setReporting(null)} onDone={(blocked) => blocked && router.dismissTo('/people')} />
    </Screen>
  );
}

const useStyles = makeStyles((colors) => ({
  body: { gap: 32 },
  profile: { alignItems: 'center', gap: 4, paddingTop: 8 },
  nameRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 2 },
  onlineDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.check },
  section: { gap: 12 },
  levels: { flexDirection: 'row', justifyContent: 'center', gap: 64, paddingTop: 12 },
  level: { alignItems: 'center', gap: 12 },
  levelIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.xs,
    backgroundColor: colors.surfaceStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  levelIconSelected: { backgroundColor: colors.primarySoft },
  toggles: { gap: 12 },
}));
