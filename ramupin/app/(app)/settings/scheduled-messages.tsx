import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText, Avatar, Button, Popup, Screen, SearchField } from '@/components/ui';
import { FriendRow } from '@/features/friends/FriendRow';
import { useFriends } from '@/features/friends/queries';
import { usePlan } from '@/features/policy/usePlan';
import { ScheduleEditor } from '@/features/settings/ScheduleEditor';
import { useRemoveScheduledMessage, useSaveScheduledMessage, useScheduledMessages } from '@/features/settings/queries';
import { makeStyles, radius, useColors } from '@/theme';
import type { ScheduledMessage } from '@/types/models';
import { showToast } from '@/utils/toast';
import { formatDate, formatTimeOfDay } from '@/utils/time';

type Draft = Omit<ScheduledMessage, 'id'> & { id?: string };

/**
 * 피그마: 예약 메시지 설정 (283:29456 / 친구 선택 283:29827 / 추가 팝업 283:29640)
 * 기획: 목록의 칸을 누르면 메시지 내용이 펼쳐짐, 메시지 추가 → 친구 선택 → 제목·내용·날짜·시간 설정
 * TODO(6단계): 예약 시각에 서버가 푸시 발송 + 받는 기기에서 TTS 재생
 */
export default function ScheduledMessagesScreen() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const { data: messages = [] } = useScheduledMessages();
  const { data: friends = [] } = useFriends();
  const save = useSaveScheduledMessage();
  const remove = useRemoveScheduledMessage();
  const { limit } = usePlan();

  const [picking, setPicking] = useState(false);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<ScheduledMessage | null>(null);

  const targets = friends.filter((f) => messages.some((m) => m.targetUserId === f.id));
  const picked = friends.find((f) => f.id === pickedId);
  /**
   * 12-15 대표 피그마 (13191:6177): 일반 등급은 '두 명'이 아니라 '두 개'. 받는 사람 수로 세면 한 명에게 여러 개를 걸 수 있었습니다.
   * 아직 갈 메시지(보낸 한 번짜리 빼고, 매일 반복은 셈) 수로 셉니다. 서버도 같은 기준으로 막습니다 (scheduled-message.service)
   */
  const messageLimit = limit('scheduledMessageRecipientLimit');
  const activeCount = messages.filter((m) => m.repeat === 'daily' || !m.sent).length;
  /** 하나 더 걸 수 있는지. 찼으면 안내하고 false */
  const checkLimit = () => {
    if (activeCount < messageLimit) return true;
    showToast(t('scheduled.limit', { limit: messageLimit }));
    return false;
  };

  const startNew = (targetUserId: string) => {
    const at = new Date(Date.now() + 60 * 60_000);
    at.setMinutes(0, 0, 0);
    setDraft({ targetUserId, title: '', body: '', scheduledAt: at.toISOString(), tts: true });
  };

  const onPickConfirm = () => {
    if (!pickedId) return;
    if (!checkLimit()) return;
    setPicking(false);
    setExpandedId(pickedId);
    startNew(pickedId);
  };

  if (picking) {
    return (
      <Screen title={t('screens.scheduledMessages')} tab="map" contentStyle={styles.content}>
        <Button
          label={picked ? t('scheduled.registerFor', { name: picked.nickname }) : t('scheduled.pickFriend')}
          variant="primaryLight"
          shape="rounded"
          disabled={!picked}
          onPress={onPickConfirm}
        />
        <SearchField placeholder={t('groups.searchFriend')} value={query} onChangeText={setQuery} />
        <View style={styles.list}>
          <AppText variant="label1" color={colors.textTertiary}>
            {t('groups.friendName')}
          </AppText>
          {friends
            .filter((f) => f.nickname.toLowerCase().includes(query.trim().toLowerCase()))
            .map((f) => (
              <FriendRow key={f.id} friend={f} selected={f.id === pickedId} onPress={() => setPickedId(f.id)} />
            ))}
        </View>
      </Screen>
    );
  }

  return (
    <Screen title={t('screens.scheduledMessages')} tab="map" contentStyle={styles.content}>
      <Button label={t('scheduled.add')} onPress={() => checkLimit() && setPicking(true)} style={styles.addButton} />
      <AppText variant="label1" color={colors.textTertiary} align="center">
        {t('scheduled.usage', { used: activeCount, limit: messageLimit })}
      </AppText>

      {targets.length === 0 ? (
        <AppText variant="label1" color={colors.textMuted} align="center">
          {t('scheduled.empty')}
        </AppText>
      ) : null}

      {targets.map((friend) => {
        const list = messages.filter((m) => m.targetUserId === friend.id).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
        const expanded = expandedId === friend.id;
        return (
          <View key={friend.id} style={styles.group}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpandedId(expanded ? null : friend.id)} style={styles.groupHeader}>
              <Avatar name={friend.nickname} imageUrl={friend.avatarUrl} online={friend.isOnline} />
              <AppText variant="listTitle" style={styles.flex}>
                {friend.nickname}
              </AppText>
              <AppText variant="label1Bold" color={colors.primary}>
                {t('scheduled.count', { count: list.length })}
              </AppText>
            </Pressable>
            {expanded ? (
              <View style={styles.groupBody}>
                <View style={styles.bodyHeader}>
                  <AppText variant="body1Bold" style={styles.flex}>
                    {t('scheduled.content')}
                  </AppText>
                  <Pressable accessibilityRole="button" onPress={() => checkLimit() && startNew(friend.id)} hitSlop={8}>
                    <Ionicons name="add-circle" size={24} color={colors.primary} />
                  </Pressable>
                </View>
                {list.map((m) => {
                  const at = new Date(m.scheduledAt);
                  return (
                    <View key={m.id} style={styles.message}>
                      <View style={styles.messageTitle}>
                        <AppText variant="body2Bold" style={styles.flex}>
                          {m.title}
                        </AppText>
                        <Pressable accessibilityRole="button" accessibilityLabel={t('common.edit')} onPress={() => setDraft(m)} hitSlop={8}>
                          <Ionicons name="pencil" size={18} color={colors.primaryLight} />
                        </Pressable>
                        <Pressable accessibilityRole="button" accessibilityLabel={t('common.delete')} onPress={() => setDeleting(m)} hitSlop={8}>
                          <Ionicons name="close-circle-outline" size={20} color={colors.primaryLight} />
                        </Pressable>
                      </View>
                      <View style={styles.messageTime}>
                        <AppText variant="label1" color={colors.textTertiary} style={styles.flex}>
                          {m.repeat === 'daily' ? t('scheduled.everyDay') : formatDate(at, 'monthDayWeekday')}
                        </AppText>
                        <AppText variant="label1" color={colors.textTertiary}>
                          {formatTimeOfDay(at)}
                        </AppText>
                        {m.tts ? <Ionicons name="volume-medium" size={16} color={colors.textTertiary} /> : null}
                      </View>
                      <View style={styles.messageBody}>
                        <AppText variant="label1">{m.body}</AppText>
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : null}
          </View>
        );
      })}

      <ScheduleEditor
        visible={!!draft}
        initial={draft}
        onCancel={() => setDraft(null)}
        onSave={(value) => save.mutate(value, { onSuccess: () => setDraft(null) })}
        saving={save.isPending}
      />
      <Popup
        visible={!!deleting}
        title={t('scheduled.deleteTitle')}
        message={deleting?.title}
        cancelLabel={t('common.cancel')}
        onCancel={() => setDeleting(null)}
        confirmLabel={t('common.delete')}
        onConfirm={() => {
          // 바로 닫습니다. 목록에서는 이미 빠지고, 실패하면 되돌리며 알림을 띄웁니다 (useRemoveScheduledMessage)
          if (deleting) remove.mutate(deleting.id);
          setDeleting(null);
        }}
      />
    </Screen>
  );
}

const useStyles = makeStyles((colors) => ({
  content: { gap: 16 },
  flex: { flex: 1 },
  addButton: { marginHorizontal: 5, marginVertical: 12 },
  list: { gap: 12 },
  group: { borderRadius: radius.md, backgroundColor: colors.surface, overflow: 'hidden' },
  groupHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 14 },
  groupBody: { borderTopWidth: 1, borderTopColor: colors.surfaceStrong, padding: 16, gap: 16 },
  bodyHeader: { flexDirection: 'row', alignItems: 'center' },
  message: { gap: 6 },
  messageTitle: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  messageTime: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  messageBody: { borderRadius: radius.xs, backgroundColor: colors.card, padding: 12, borderWidth: 1, borderColor: colors.surfaceStrong },
}));
