import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';

import { groupsApi } from '@/api/endpoints/groups';
import { AppText, Avatar, ChipTabs, MenuItem, Popup, QueryState, Screen, ToggleRow } from '@/components/ui';
import { forgetRoom } from '@/features/chat/queries';
import { RequestSentPopup } from '@/features/friends/RequestSentPopup';
import { useFriends, useSendFriendRequest } from '@/features/friends/queries';
import { useGroup, useGroupAdmin, useInviteLink, useLeaveGroup } from '@/features/groups/queries';
import { ReportSheet, type ReportTarget } from '@/features/safety/ReportSheet';
import { useIsMe } from '@/stores/authStore';
import { makeStyles, radius, useColors } from '@/theme';
import { showToast } from '@/utils/toast';
import { formatDate } from '@/utils/time';

type LinkDays = '1' | '7' | '30';

/**
 * 링크 유효기간·새 링크·링크 끄기, 멤버 권한(초대·사진), 그룹 기본 위치 공개.
 * 대표 리포트(12-07): 기능이 다 갖춰지지 않았고(기본 위치 공개는 저장만 되고 쓰는 곳이 없음, 권한은 앱 쪽 안내가 없음)
 * 나중에 여행·운동 앱에서 쓰려고 만든 것이라 화면에서 숨깁니다. 서버와 아래 코드는 그대로 둡니다 — 다시 보이려면 true
 */
const SHOW_FUTURE_GROUP_SETTINGS = false;

/**
 * 피그마: 그룹 설정 - 방장 (283:39250) / 멤버 (283:36264)
 * 보완 화면 설계 4.20 (피그마 v2.4 1015:51547): 최대 인원(방장 플랜 기준), 초대 링크(복사·유효기간·새로 만들기·끄기),
 * 멤버 권한(초대·사진 올리기·그룹 기본 위치 공개), 그룹방 나가기(방장은 넘긴 뒤), 그룹 삭제(사진·대화 모두).
 * 그룹 프리미엄은 없앴습니다 (10-26 대표님: 혜택은 개인 등급 플래티넘·트리니티만).
 */
export default function GroupSettingsScreen() {
  const { groupId } = useLocalSearchParams<{ groupId: string }>();
  const { data: group } = useGroup(groupId);
  // 1:1 대화방은 그룹 설정(인원·초대 링크·권한)이 아니라 상대 기준 설정만 (대표 리포트 31)
  if (group?.isDirect) return <DirectRoomSettings groupId={groupId} />;
  return <GroupRoomSettings groupId={groupId} />;
}

/** 1:1 대화방 설정: 상대 공유 설정 · 신고/차단 · 대화방 나가기 */
function DirectRoomSettings({ groupId }: { groupId: string }) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const isMe = useIsMe();
  const queryClient = useQueryClient();
  const { data: group } = useGroup(groupId);
  const leave = useLeaveGroup(groupId);
  const admin = useGroupAdmin(groupId);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [reporting, setReporting] = useState<ReportTarget | null>(null);
  const other = group?.members.find((m) => !isMe(m.id));
  // 12-15 대표 피그마 "대화방에서 친구 추가가 안됩니다": 1:1 방에는 사람을 더할 곳이 없었습니다.
  //   친구면 → 이 친구를 넣은 채로 새 그룹 대화방 만들기 (1:1 방은 두 사람 방이라 그대로 두고 새 방을 만듭니다)
  //   친구가 아니면(삭제한 친구 등) → 이 사람에게 친구 요청
  const { data: friends, isSuccess: friendsLoaded } = useFriends();
  const isFriend = !!other && !!friends?.some((f) => f.id === other.id);
  const sendRequest = useSendFriendRequest();
  const [sentTo, setSentTo] = useState<string | null>(null);

  const onLeave = () =>
    leave.mutate(undefined, {
      onSuccess: () => {
        setConfirmLeave(false);
        // 1:1 방은 나가면 기기에도 남기지 않습니다. 남기면 같은 이름 방이 목록에 둘 보입니다 (대표 리포트 13·45)
        forgetRoom(groupId, queryClient);
        router.dismissTo('/people');
      },
      onError: () => {
        setConfirmLeave(false);
        showToast(t('common.requestFailed'));
      },
    });

  return (
    <Screen title={t('chat.directSettings')} tab="people" contentStyle={styles.content}>
      {other ? (
        <View style={styles.header}>
          <Avatar name={other.nickname} imageUrl={other.avatarUrl} size={64} />
          <AppText variant="listTitle">{other.nickname}</AppText>
        </View>
      ) : null}
      <MuteRow muted={group?.muted ?? false} onChange={(muted) => admin.mutate(() => groupsApi.setMuted(groupId, muted))} />
      {other?.myShareLevel ? (
        <MenuItem label={t('chat.directShare')} onPress={() => router.push(`/settings/share/${other.id}?from=people`)} />
      ) : null}
      {other && friendsLoaded && isFriend ? (
        <MenuItem
          variant="plain"
          label={t('chat.addToChat')}
          icon={<Ionicons name="person-add-outline" size={22} color={colors.text} />}
          onPress={() => router.push({ pathname: '/groups/create', params: { with: other.id } })}
        />
      ) : null}
      {other && friendsLoaded && !isFriend ? (
        <MenuItem
          variant="plain"
          label={t('chat.addFriend', { name: other.nickname })}
          icon={<Ionicons name="person-add-outline" size={22} color={colors.text} />}
          onPress={() =>
            !sendRequest.isPending &&
            sendRequest.mutate(
              { userId: other.id },
              {
                onSuccess: (result) =>
                  result.status === 'accepted' ? showToast(t('friendAdd.becameFriends', { name: other.nickname })) : setSentTo(other.nickname),
              },
            )
          }
        />
      ) : null}
      {other ? (
        <MenuItem
          variant="plain"
          label={t('chat.reportBlock', { name: other.nickname })}
          color={colors.danger}
          icon={<Ionicons name="alert-circle-outline" size={22} color={colors.danger} />}
          onPress={() => setReporting({ userId: other.id, nickname: other.nickname, kind: 'profile' })}
        />
      ) : null}
      <MenuItem
        variant="plain"
        label={t('chat.leaveDirect')}
        icon={<Ionicons name="log-out-outline" size={22} color={colors.text} />}
        onPress={() => setConfirmLeave(true)}
      />
      <Popup
        visible={confirmLeave}
        title={t('chat.leaveDirectTitle')}
        message={t('chat.leaveDirectMessage')}
        cancelLabel={t('common.cancel')}
        onCancel={() => setConfirmLeave(false)}
        onDismiss={() => setConfirmLeave(false)}
        confirmLabel={t('chat.leaveDirect')}
        onConfirm={onLeave}
      />
      <ReportSheet target={reporting} onClose={() => setReporting(null)} onDone={(blocked) => blocked && router.dismissTo('/people')} />
      <RequestSentPopup nickname={sentTo} onClose={() => setSentTo(null)} />
    </Screen>
  );
}

function GroupRoomSettings({ groupId }: { groupId: string }) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const isMe = useIsMe();
  const { data: group, isLoading, isError, refetch } = useGroup(groupId);
  const { data: link, refetch: refetchLink } = useInviteLink(groupId);
  const admin = useGroupAdmin(groupId);
  const leave = useLeaveGroup(groupId);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [days, setDays] = useState<LinkDays>('7');

  const myRole = group?.myRole ?? (isMe(group?.ownerId) ? 'owner' : 'member');
  const isOwner = myRole === 'owner';
  const canInvite = myRole !== 'member' || group?.invitePermission !== 'admins';
  const owner = group?.members.find((m) => m.role === 'owner');

  const onLeave = () =>
    leave.mutate(undefined, {
      onSuccess: () => {
        setConfirmLeave(false);
        router.dismissTo('/people');
      },
      onError: (error) => {
        setConfirmLeave(false);
        const message = (error as { response?: { data?: { message?: unknown } } }).response?.data?.message;
        showToast(typeof message === 'string' ? message : t('common.requestFailed'));
      },
    });

  const newLink = () =>
    admin.mutate(async () => {
      await groupsApi.inviteLink(groupId, { days: Number(days) as 1 | 7 | 30, renew: true });
      await refetchLink();
    });

  const offLink = () =>
    admin.mutate(async () => {
      await groupsApi.revokeInviteLink(groupId);
      await refetchLink();
    });

  return (
    <Screen title={t('screens.groupSettings')} tab="people" contentStyle={styles.content}>
      {isLoading || isError || !group ? (
        <QueryState loading={isLoading} error={isError} onRetry={() => void refetch()} />
      ) : (
        <>
          <View style={styles.header}>
            <AppText variant="listTitle">{group.name}</AppText>
            <AppText variant="label2" color={colors.textTertiary}>
              {t('groups.ownerAndCount', { owner: owner?.nickname ?? '', count: group.memberCount })}
            </AppText>
          </View>

          <Section title={t('groups.sectionBasic')}>
            <MenuItem label={`${t('groups.manageMembers')} · ${t('groups.memberCount', { count: group.memberCount })}`} onPress={() => router.push(`/groups/${groupId}/members`)} />
            {isOwner ? <MenuItem label={t('groups.rename')} onPress={() => router.push(`/groups/${groupId}/rename`)} /> : null}
            <Row label={t('groups.maxMembers')} value={t('groups.maxMembersValue', { count: group.memberLimit ?? 50 })} />
            <MuteRow muted={group.muted ?? false} onChange={(muted) => admin.mutate(() => groupsApi.setMuted(groupId, muted))} />
          </Section>

          {canInvite ? (
            <Section title={t('groups.inviteLink')}>
              <View style={styles.linkBox}>
                <AppText variant="label1" numberOfLines={1} style={styles.flex} color={link ? colors.primary : colors.textMuted}>
                  {link ? link.url.replace(/^https?:\/\//, '') : t('groups.noLink')}
                </AppText>
                {/* '새 링크 만들기' 를 숨겨, 링크가 없을 때(처음·만료)는 복사를 누르면 만들어 복사합니다 */}
                {link || !SHOW_FUTURE_GROUP_SETTINGS ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={async () => {
                      try {
                        const url = link?.url ?? (await groupsApi.inviteLink(groupId)).url;
                        await Clipboard.setStringAsync(url);
                        showToast(t('groups.linkCopied'));
                        if (!link) void refetchLink();
                      } catch {
                        showToast(t('common.requestFailed'));
                      }
                    }}
                    style={styles.copy}
                  >
                    <AppText variant="label2">{t('groups.copy')}</AppText>
                  </Pressable>
                ) : null}
              </View>
              {link ? (
                <AppText variant="caption" color={colors.textTertiary}>
                  {t('groups.linkExpires', { date: formatDate(link.expiresAt, 'monthDay') })}
                </AppText>
              ) : null}
              {SHOW_FUTURE_GROUP_SETTINGS ? (
                <>
                  <View style={styles.row}>
                    <AppText variant="label1" color={colors.textSecondary} style={styles.flex}>
                      {t('groups.linkDays')}
                    </AppText>
                    <ChipTabs<LinkDays>
                      tone="dark"
                      value={days}
                      onChange={setDays}
                      options={[
                        { value: '1', label: t('groups.days', { count: 1 }) },
                        { value: '7', label: t('groups.days', { count: 7 }) },
                        { value: '30', label: t('groups.days', { count: 30 }) },
                      ]}
                    />
                  </View>
                  <View style={styles.row}>
                    <Pressable accessibilityRole="button" onPress={newLink} style={[styles.linkButton, styles.flex]}>
                      <AppText variant="label1">{t('groups.newLink')}</AppText>
                    </Pressable>
                    <Pressable accessibilityRole="button" onPress={offLink} disabled={!link} style={[styles.linkButton, styles.flex, !link && styles.dimmed]}>
                      <AppText variant="label1" color={colors.danger}>
                        {t('groups.linkOff')}
                      </AppText>
                    </Pressable>
                  </View>
                </>
              ) : null}
            </Section>
          ) : null}

          {SHOW_FUTURE_GROUP_SETTINGS ? (
            <Section title={t('groups.sectionPermissions')}>
              <PermissionRow
                label={t('groups.permInvite')}
                value={group.invitePermission ?? 'all'}
                editable={isOwner}
                onChange={(v) => admin.mutate(() => groupsApi.updateSettings(groupId, { invitePermission: v }))}
              />
              <PermissionRow
                label={t('groups.permPhoto')}
                value={group.photoPermission ?? 'all'}
                editable={isOwner}
                onChange={(v) => admin.mutate(() => groupsApi.updateSettings(groupId, { photoPermission: v }))}
              />
              <View style={styles.row}>
                <View style={styles.flex}>
                  <AppText variant="label1">{t('groups.defaultShare')}</AppText>
                  <AppText variant="caption" color={colors.textTertiary}>
                    {t('groups.defaultShareNote')}
                  </AppText>
                </View>
                {isOwner ? (
                  <ChipTabs<'exact' | 'blurred'>
                    tone="dark"
                    value={group.defaultShareLevel ?? 'exact'}
                    onChange={(v) => admin.mutate(() => groupsApi.updateSettings(groupId, { defaultShareLevel: v }))}
                    options={[
                      { value: 'exact', label: t('friendShare.exact') },
                      { value: 'blurred', label: t('friendShare.blurred') },
                    ]}
                  />
                ) : (
                  <AppText variant="label1Bold">{t(`friendShare.${group.defaultShareLevel ?? 'exact'}`)}</AppText>
                )}
              </View>
            </Section>
          ) : null}

          <MenuItem
            variant="plain"
            label={isOwner && group.memberCount > 1 ? `${t('groups.leave')} · ${t('groups.leaveAfterTransfer')}` : t('groups.leave')}
            icon={<Ionicons name="log-in-outline" size={22} color={colors.text} />}
            onPress={() => (isOwner && group.memberCount > 1 ? showToast(t('groups.transferFirst')) : setConfirmLeave(true))}
          />
          {isOwner ? (
            <MenuItem
              variant="plain"
              label={`${t('groups.deleteGroup')} · ${t('groups.deleteGroupNote')}`}
              color={colors.danger}
              icon={<Ionicons name="trash-outline" size={22} color={colors.danger} />}
              onPress={() => setConfirmDelete(true)}
            />
          ) : null}
        </>
      )}

      <Popup
        visible={confirmLeave}
        title={t('groups.leaveTitle')}
        message={t('groups.leaveMessage')}
        cancelLabel={t('common.cancel')}
        onCancel={() => setConfirmLeave(false)}
        onDismiss={() => setConfirmLeave(false)}
        confirmLabel={t('groups.leave')}
        onConfirm={onLeave}
      />
      <Popup
        visible={confirmDelete}
        title={t('groups.deleteTitle', { name: group?.name })}
        message={t('groups.deleteMessage')}
        cancelLabel={t('common.cancel')}
        onCancel={() => setConfirmDelete(false)}
        onDismiss={() => setConfirmDelete(false)}
        confirmLabel={t('groups.deleteGroup')}
        onConfirm={() => {
          setConfirmDelete(false);
          admin.mutate(() => groupsApi.remove(groupId), { onSuccess: () => router.dismissTo('/people') });
        }}
      />
    </Screen>
  );
}

/** 이 방 알림 끄기 (대표 리포트 36). SOS 는 끌 수 없어 따로 안내합니다 */
function MuteRow({ muted, onChange }: { muted: boolean; onChange: (muted: boolean) => void }) {
  const { t } = useTranslation();
  return <ToggleRow title={t('groups.mute')} description={t('groups.muteDesc')} value={muted} onValueChange={onChange} />;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View style={styles.section}>
      <AppText variant="label1" color={colors.textLabel}>
        {title}
      </AppText>
      {children}
    </View>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View style={styles.row}>
      <AppText variant="label1" style={styles.flex}>
        {label}
      </AppText>
      <AppText variant="label1" color={colors.textTertiary}>
        {value}
      </AppText>
    </View>
  );
}

/** 멤버 권한 한 줄: 방장·관리자 / 모두 (방장만 바꿈) */
function PermissionRow({ label, value, editable, onChange }: { label: string; value: 'all' | 'admins'; editable: boolean; onChange: (v: 'all' | 'admins') => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.row}>
      <AppText variant="label1" style={styles.flex}>
        {label}
      </AppText>
      {editable ? (
        <ChipTabs<'all' | 'admins'>
          tone="dark"
          value={value}
          onChange={onChange}
          options={[
            { value: 'admins', label: t('groups.permAdmins') },
            { value: 'all', label: t('groups.permAll') },
          ]}
        />
      ) : (
        <AppText variant="label1Bold">{t(value === 'admins' ? 'groups.permAdmins' : 'groups.permAll')}</AppText>
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  content: { gap: 24, paddingTop: 24 },
  flex: { flex: 1 },
  dimmed: { opacity: 0.4 },
  header: { alignItems: 'center', gap: 4 },
  section: { gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40 },
  linkBox: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: radius.md, backgroundColor: colors.surface },
  copy: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.full, backgroundColor: colors.surfaceStrong },
  linkButton: { alignItems: 'center', paddingVertical: 12, borderRadius: radius.md, backgroundColor: colors.surface },
}));
