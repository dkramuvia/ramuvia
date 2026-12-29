import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useMessageStore, type IncomingMessage } from './messageStore';
import { AppText, Button } from '@/components/ui';
import { speakTitleBody } from '@/features/notifications/dataOnlyPush';
import { makeStyles, radius, useColors } from '@/theme';
import { formatDate, formatTimeOfDay } from '@/utils/time';

/**
 * 받은 예약 메시지·안심존 알림 (12-11 대표 에러리포트, 피그마 Error report 20261211).
 *   - 위쪽 배너 "메시지가 왔어요 [확인][닫기]": 앱을 보고 있을 때 왔을 때
 *   - 내용 창: 보낸 친구 · 보낸 시간 · 내용 · 음성으로 듣기 · [전체 기록보기] [닫기]
 * 지도의 편지 아이콘은 MessageEnvelopeButton 입니다.
 */
export function IncomingMessageHost() {
  const current = useMessageStore((s) => s.unread[0]);
  const count = useMessageStore((s) => s.unread.length);
  const open = useMessageStore((s) => s.open);
  const banner = useMessageStore((s) => s.banner);
  return (
    <>
      {banner && current ? <MessageBanner message={current} /> : null}
      <MessagePopup message={open ? current : undefined} remaining={count - 1} />
    </>
  );
}

function MessageBanner({ message }: { message: IncomingMessage }) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { openPopup, closeBanner } = useMessageStore.getState();
  return (
    <View style={[styles.bannerWrap, { top: insets.top + 8 }]} pointerEvents="box-none">
      <View style={styles.banner}>
        <View style={styles.bannerTitle}>
          <Ionicons name="mail-unread" size={22} color={colors.primary} />
          <AppText variant="body2Bold" style={styles.flex} numberOfLines={1}>
            {t(message.kind === 'geofence' ? 'incoming.geofenceArrived' : 'incoming.arrived')}
          </AppText>
        </View>
        <View style={styles.bannerButtons}>
          <Button label={t('incoming.view')} size="sm" onPress={openPopup} style={styles.flex} />
          <Button label={t('incoming.close')} size="sm" variant="neutral" onPress={closeBanner} style={styles.flex} />
        </View>
      </View>
    </View>
  );
}

function MessagePopup({ message, remaining }: { message?: IncomingMessage; remaining: number }) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const { readCurrent, closePopup } = useMessageStore.getState();
  const geofence = message?.kind === 'geofence';
  const when = message ? `${formatDate(new Date(message.at), 'monthDayWeekday')} ${formatTimeOfDay(message.at)}` : '';

  return (
    <Modal visible={!!message} transparent animationType="fade" statusBarTranslucent onRequestClose={closePopup}>
      <View style={styles.backdrop}>
        {message ? (
          <View style={styles.card}>
            <View style={styles.header}>
              <Ionicons name={geofence ? 'location' : 'mail-open'} size={24} color={colors.primary} />
              <AppText variant="title3" style={styles.flex}>
                {t(geofence ? 'incoming.geofenceArrived' : 'incoming.arrived')}
              </AppText>
              {/*
                12-15 대표 피그마: 아래 [닫기] 는 한 건씩 읽음이라, 쌓인 알림을 전부 넘겨야 창이 닫혔습니다.
                위 X 는 창을 바로 닫습니다 (뒤로 가기와 같음 — 지금 것만 읽음, 남은 것은 편지 아이콘으로)
              */}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('incoming.close')}
                hitSlop={12}
                onPress={closePopup}
                style={({ pressed }) => pressed && styles.pressed}
              >
                <Ionicons name="close" size={24} color={colors.textSecondary} />
              </Pressable>
            </View>

            {message.senderName ? <Row label={t(geofence ? 'incoming.friend' : 'incoming.sender')} value={message.senderName} /> : null}
            <Row label={t(geofence ? 'incoming.at' : 'incoming.sentAt')} value={when} />

            <View style={styles.content}>
              <AppText variant="label1" color={colors.textTertiary}>
                {t('incoming.content')}
              </AppText>
              {message.title ? <AppText variant="body1Bold">{message.title}</AppText> : null}
              <AppText variant="body1">{message.body}</AppText>
            </View>

            <Pressable
              accessibilityRole="button"
              onPress={() => speakTitleBody(message.title, message.body)}
              style={({ pressed }) => [styles.listen, pressed && styles.pressed]}
            >
              <AppText variant="body2">{t('incoming.listen')}</AppText>
              <Ionicons name="play-circle" size={26} color={colors.sos} />
            </Pressable>

            {remaining > 0 ? (
              <AppText variant="label1" color={colors.textTertiary} style={styles.more}>
                {t('incoming.more', { count: remaining })}
              </AppText>
            ) : null}

            <View style={styles.buttons}>
              <Button
                label={t('incoming.viewAll')}
                variant="dark"
                size="md"
                onPress={() => {
                  closePopup();
                  router.push('/settings/history');
                }}
                style={styles.flex}
              />
              {/* 닫기 = 읽음. 남은 게 있으면 다음 것을 보여 줍니다 */}
              <Button label={t('incoming.close')} size="md" onPress={readCurrent} style={styles.flex} />
            </View>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View style={styles.row}>
      <AppText variant="label1" color={colors.textTertiary} style={styles.rowLabel}>
        {label}
      </AppText>
      <AppText variant="body2" style={styles.flex}>
        {value}
      </AppText>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  bannerWrap: { position: 'absolute', left: 12, right: 12, zIndex: 110 },
  banner: {
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.surfaceStrong,
    padding: 12,
    gap: 10,
    elevation: 8,
    shadowColor: colors.black,
    shadowOpacity: 0.15,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  bannerTitle: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  bannerButtons: { flexDirection: 'row', gap: 8 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  card: { width: '100%', maxWidth: 362, borderRadius: 10, backgroundColor: colors.popup, padding: 20, gap: 12 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowLabel: { width: 72 },
  content: { gap: 4, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.surfaceStrong },
  listen: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceStrong,
  },
  more: { textAlign: 'center' },
  buttons: { flexDirection: 'row', gap: 8, marginTop: 4 },
}));
