import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, SectionList, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { feedApi } from '@/api';
import { AppText, BottomNav, ChipTabs, Header, Popup, QueryState } from '@/components/ui';
import { openHistoryItem } from '@/features/alerts/historyDetail';
import { useMessageStore } from '@/features/alerts/messageStore';
import i18n from '@/i18n';
import { useHistory, useJourney, useJourneyStats } from '@/features/settings/queries';
import { formatDistance, usePreferencesStore } from '@/stores/preferencesStore';
import { useAuthStore } from '@/stores/authStore';
import { layout, makeStyles, radius, useColors } from '@/theme';
import type { FeedItemType, HistoryEvent, HistoryEventType } from '@/types/models';
import { formatDate, formatTimeOfDay } from '@/utils/time';

/** views: 위치 확인 기록. 따로 있던 메뉴를 히스토리 탭으로 합쳤습니다 (대표 리포트 2차 111) */
type Tab = 'all' | 'safety' | 'place' | 'views';

/**
 * 대표 리포트 95: 종류마다 아이콘. 서버가 새 종류를 보내면 DEFAULT_ICON.
 * 12-15 대표 피그마 (13191:6156): 히스토리 내용에 맞는 아이콘으로 — 예약메시지·안전지역이동·한 장소에 오래 머묾·배터리잔량·
 * SOS기록·친구요청·배터리방전·위치확인안됨·전화기 꺼짐·내위치 확인. 피그마의 새 그림은 아직 앱에 없어
 * 있는 그림 중 가장 가까운 것을 씁니다 (TODO: 피그마에서 그림을 받으면 assets/icons/history-*.png 로 바꿈)
 */
const ICON = {
  scheduled: require('../../../assets/icons/settings/scheduled-message.png'),
  zoneMove: require('../../../assets/icons/settings/map.png'),
  longStay: require('../../../assets/icons/settings/location-collect.png'),
  battery: require('../../../assets/icons/alert-battery.png'),
  batteryDead: require('../../../assets/icons/history-battery.png'),
  phoneOff: require('../../../assets/icons/alert-no-movement.png'),
  sos: require('../../../assets/icons/settings/sos-history.png'),
  friendRequest: require('../../../assets/icons/settings/friends.png'),
  gpsLost: require('../../../assets/icons/map-my-location.png'),
  myLocationChecked: require('../../../assets/icons/settings/watchers.png'),
};
const EVENT_ICONS: Record<HistoryEventType, number> = {
  sos: ICON.sos,
  geofenceArrive: ICON.zoneMove,
  geofenceLeave: ICON.zoneMove,
  batteryLow: ICON.battery,
  gpsLost: ICON.gpsLost,
  noMovement: ICON.longStay,
  speeding: require('../../../assets/icons/alert-speeding.png'),
  dangerZone: require('../../../assets/icons/history-sos.png'),
  nearby: require('../../../assets/icons/feed-nearby.png'),
  friendRequest: ICON.friendRequest,
  placeShared: require('../../../assets/icons/card-place.png'),
  notice: require('../../../assets/icons/card-request.png'),
};
const DEFAULT_ICON = require('../../../assets/icons/card-request.png');

/**
 * 같은 종류 안에서도 내용에 따라 아이콘을 나눕니다 (12-15 대표 피그마).
 * 배터리 갈래는 단계로 셋: 'low' = 배터리잔량, 'zero' = 배터리방전, 그 밖('3h' 등) = 전화기가 꺼진 지 N시간
 */
function eventIcon(event: HistoryEvent): number {
  const payload = (event.payload ?? {}) as { kind?: unknown; stage?: unknown };
  if (event.type === 'batteryLow') {
    const stage = event.detail?.stage ?? (typeof payload.stage === 'string' ? payload.stage : undefined);
    if (stage === 'zero') return ICON.batteryDead;
    if (stage && stage !== 'low') return ICON.phoneOff;
    return ICON.battery;
  }
  if (event.type === 'notice' && (event.id.startsWith('scheduled-') || payload.kind === 'scheduledMessage')) return ICON.scheduled;
  return EVENT_ICONS[event.type] ?? DEFAULT_ICON;
}
const FEED_ICONS: Partial<Record<FeedItemType, number>> = {
  stay: require('../../../assets/icons/feed-stay.png'),
  nearby: require('../../../assets/icons/feed-nearby.png'),
  // 12-15 대표 피그마: '내위치 확인' (친구가 내 위치를 확인함)
  checkedLocation: ICON.myLocationChecked,
};
const PLACE_PIN = require('../../../assets/icons/place-pin.png');

/**
 * 피그마: 히스토리 전체 (283:25776) / 장소·이동 (283:25871)
 * 기획: 전체 = 알림 내역, 긴급/안전 = 긴급 알림만, 장소/이동 = 장소 기록과 이동 히스토리 (이동 기록을 누르면 하루 여정)
 */
export default function HistoryScreen() {
  const styles = useStyles();
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('all');

  return (
    <SafeAreaView edges={['top']} style={styles.container}>
      <Header title={t('screens.history')} />
      <View style={styles.tabs}>
        <ChipTabs
          value={tab}
          onChange={setTab}
          options={[
            { value: 'all', label: t('history.all') },
            { value: 'safety', label: t('history.safety') },
            { value: 'place', label: t('history.place') },
            { value: 'views', label: t('history.views') },
          ]}
        />
      </View>
      {/* 대표 리포트 2차 110: 탭을 바꾸면 불러오는 동안 목록 자리가 줄어 아래 메뉴가 위로 올라왔습니다. 자리를 늘 채웁니다 */}
      <View style={styles.flex}>
        {tab === 'place' ? (
          <PlaceHistory />
        ) : tab === 'views' ? (
          <ViewsHistory />
        ) : (
          <EventHistory category={tab === 'safety' ? 'safety' : undefined} />
        )}
      </View>
      <BottomNav active="map" />
    </SafeAreaView>
  );
}

function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const date = formatDate(d, 'monthDayWeekday');
  if (d.toDateString() === today.toDateString()) return i18n.t('history.today', { date });
  if (d.toDateString() === yesterday.toDateString()) return i18n.t('history.yesterday', { date });
  return date;
}

/** 날짜별로 묶기 (최신 순서 그대로) */
function byDay<T extends { createdAt: string }>(items: T[]) {
  const groups = new Map<string, T[]>();
  items.forEach((e) => {
    const key = new Date(e.createdAt).toDateString();
    groups.set(key, [...(groups.get(key) ?? []), e]);
  });
  return [...groups.values()].map((data) => ({ title: dayLabel(data[0].createdAt), data }));
}

/**
 * 기록 한 줄. 대표 리포트 2차 109: 칸이 너무 커서 한 화면에 몇 개 안 보였습니다.
 * 아이콘을 작게, 시각을 같은 줄 오른쪽에 두어 높이를 절반쯤으로 줄였습니다
 */
function HistoryRow({
  icon,
  message,
  time,
  sos,
  isNew,
  onPress,
}: {
  icon?: number;
  message: string;
  time: string;
  sos?: boolean;
  /** 아직 읽지 않은 받은 메시지 (12-15 대표 피그마: NEW 로 표시, 내용을 보면 사라짐) */
  isNew?: boolean;
  onPress?: () => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  return (
    <Pressable accessibilityRole="button" disabled={!onPress} onPress={onPress} style={[styles.eventCard, sos && styles.eventSos]}>
      {icon ? <Image source={icon} style={styles.eventIcon} /> : null}
      {isNew ? (
        <View style={styles.newBadge}>
          <AppText variant="microBold" color={colors.white}>
            {t('history.new')}
          </AppText>
        </View>
      ) : null}
      {/* SOS 칸은 늘 연분홍이라 그 위 글자도 고정으로 어둡게 (테마를 따르면 다크에서 안 보입니다) */}
      <AppText variant="body2Bold" color={sos ? ON_SOS : colors.text} style={styles.flex}>
        {message}
      </AppText>
      <AppText variant="label2" color={sos ? ON_SOS_SUB : colors.textTertiary}>
        {time}
      </AppText>
    </Pressable>
  );
}

function ViewsHistory() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const { data: feed = [], isLoading, isError, refetch } = useQuery({ queryKey: ['feed'], queryFn: feedApi.list });
  const sections = useMemo(() => byDay(feed), [feed]);

  if (isLoading || isError) return <QueryState loading={isLoading} error={isError} onRetry={() => void refetch()} />;

  return (
    <SectionList
      sections={sections}
      keyExtractor={(e) => e.id}
      contentContainerStyle={styles.list}
      stickySectionHeadersEnabled={false}
      ListEmptyComponent={
        <AppText variant="label1" color={colors.textMuted} align="center" style={styles.empty}>
          {t('locationViews.empty')}
        </AppText>
      }
      renderSectionHeader={({ section }) => (
        <AppText variant="label1" color={colors.textSecondary} style={styles.sectionHeader}>
          {section.title}
        </AppText>
      )}
      renderItem={({ item }) => <HistoryRow icon={FEED_ICONS[item.type]} message={item.message} time={formatTimeOfDay(item.createdAt)} />}
    />
  );
}

function EventHistory({ category }: { category?: 'safety' }) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const { data: events = [], isLoading, isError, refetch } = useHistory(category);
  // 받은 예약 메시지·공지 같은 글 알림. 눌러도 아무것도 안 떠 내용을 볼 수 없었습니다 (대표 리포트 12-07)
  const [notice, setNotice] = useState<HistoryEvent | null>(null);
  // 12-15 대표 피그마 (13191:6150): 새로 받은 메시지는 NEW. 지도 편지 아이콘의 '읽지 않은 메시지'와 같은 목록입니다
  const unread = useMessageStore((s) => s.unread);
  const unreadIds = useMemo(() => new Set(unread.map((m) => m.id)), [unread]);

  const sections = useMemo(() => byDay<HistoryEvent>(events), [events]);

  if (isLoading || isError) return <QueryState loading={isLoading} error={isError} onRetry={() => void refetch()} />;

  const noticeText = notice ? noticeContent(notice) : null;

  return (
    <>
      <SectionList
        sections={sections}
        keyExtractor={(e) => e.id}
        contentContainerStyle={styles.list}
        stickySectionHeadersEnabled={false}
        ListEmptyComponent={
          <AppText variant="label1" color={colors.textMuted} align="center" style={styles.empty}>
            {t('history.empty')}
          </AppText>
        }
        renderSectionHeader={({ section }) => (
          <AppText variant="label1" color={colors.textSecondary} style={styles.sectionHeader}>
            {section.title}
          </AppText>
        )}
        renderItem={({ item }) => (
          <HistoryRow
            icon={eventIcon(item)}
            message={item.message}
            time={formatTimeOfDay(item.createdAt)}
            sos={item.type === 'sos'}
            isNew={unreadIds.has(item.id)}
            // 대표 리포트 4차: 예시('지원님')가 아니라 그 알림의 실제 값으로 엽니다 (historyDetail.ts)
            onPress={() => {
              // 내용을 열면 읽음 → NEW 와 지도 편지 아이콘에서 빠집니다
              if (unreadIds.has(item.id)) useMessageStore.getState().markRead(item.id);
              if (item.type === 'notice') setNotice(item);
              else void openHistoryItem(item);
            }}
          />
        )}
      />
      <Popup
        visible={!!notice}
        title={noticeText?.title ?? ''}
        message={noticeText?.body}
        confirmLabel={t('common.confirm')}
        onConfirm={() => setNotice(null)}
        onDismiss={() => setNotice(null)}
      >
        {noticeText?.sender ? (
          <AppText variant="label1" color={colors.textTertiary}>
            {`${t('incoming.sender')}: ${noticeText.sender}`}
          </AppText>
        ) : null}
        {notice ? (
          <AppText variant="label1" color={colors.textTertiary}>
            {`${formatDate(new Date(notice.createdAt), 'monthDayWeekday')} ${formatTimeOfDay(notice.createdAt)}`}
          </AppText>
        ) : null}
      </Popup>
    </>
  );
}

/**
 * 글 알림의 제목·내용. 서버(detail)나 기기 보관함(payload)에 따로 있으면 그것으로,
 * 없으면(예전에 남은 알림) 목록 문구 전체를 내용으로 보여 줍니다
 */
function noticeContent(event: HistoryEvent): { title: string; body: string; sender?: string } {
  const payload = (event.payload ?? {}) as { kind?: unknown; title?: unknown; body?: unknown; senderName?: unknown };
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
  const scheduled = event.id.startsWith('scheduled-') || payload.kind === 'scheduledMessage';
  const fallbackTitle = i18n.t(scheduled ? 'history.scheduledMessage' : 'history.notice');
  const title = text(event.detail?.title) ?? text(payload.title);
  const body = text(event.detail?.body) ?? text(payload.body);
  // 제목이 앱 이름이면 대신 '받은 예약 메시지'·'알림' 으로
  const shownTitle = title && title !== '라무핀' && title !== 'RamuPin' ? title : fallbackTitle;
  // 보낸 친구 (12-11 대표 에러리포트). 서버 내역은 detail.nickname, 기기 보관함은 푸시의 senderName
  const sender = scheduled ? (text(event.detail?.nickname) ?? text(payload.senderName)) : undefined;
  return { title: shownTitle, body: body ?? event.message, sender };
}

function PlaceHistory() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const me = useAuthStore((s) => s.user);
  const unit = usePreferencesStore((s) => s.distanceUnit);
  const { data: journey, isLoading, isError, refetch } = useJourney(me?.id ?? '');
  // 위쪽 합계는 최근 7일·30일 (서버 통계). 날짜별 칸은 오늘 여정
  const [days, setDays] = useState<7 | 30>(7);
  const { data: stats } = useJourneyStats(days);

  if (isLoading || isError) return <QueryState loading={isLoading} error={isError} onRetry={() => void refetch()} />;
  if (!journey) return null;

  const mostVisited = stats?.topPlaces[0];

  const periodSummary = stats ? (
    <View style={styles.summaryRow}>
      <AppText variant="body2Bold" style={styles.flex}>
        {t('history.totalDistance', { distance: formatDistance(stats.totalDistanceM, unit) })}
      </AppText>
      <View style={styles.visited}>
        <Image source={PLACE_PIN} style={styles.pinIcon} />
        <AppText variant="body2Bold">{t('history.visited', { count: stats.stopCount })}</AppText>
      </View>
    </View>
  ) : null;

  const summary = (
    <View style={styles.summaryRow}>
      <AppText variant="body2Bold" style={styles.flex}>
        {t('history.totalDistance', { distance: formatDistance(journey.totalDistanceM, unit) })}
      </AppText>
      <View style={styles.visited}>
        <Image source={PLACE_PIN} style={styles.pinIcon} />
        <AppText variant="body2Bold">{t('history.visited', { count: journey.stops.length })}</AppText>
      </View>
    </View>
  );

  return (
    <SectionList
      sections={[{ title: dayLabel(`${journey.date}T12:00:00`), data: [journey] }]}
      keyExtractor={(j) => j.date}
      contentContainerStyle={styles.list}
      stickySectionHeadersEnabled={false}
      ListHeaderComponent={
        <View style={styles.placeHeader}>
          <AppText variant="body2Bold">{t('history.myPlaces')}</AppText>
          <ChipTabs<'7' | '30'>
            tone="dark"
            value={String(days) as '7' | '30'}
            onChange={(v) => setDays(v === '30' ? 30 : 7)}
            options={[
              { value: '7', label: t('history.last7') },
              { value: '30', label: t('history.last30') },
            ]}
          />
          {/* 대표 리포트 3차: 최근 7일·30일 합계를 누르면 그동안 머문 곳을 지도로 */}
          <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/journey/places', params: { days: String(days) } })} style={styles.periodCard}>
            {periodSummary}
            {mostVisited ? <AppText variant="label1">{t('history.mostVisited', { place: mostVisited.name, count: mostVisited.count })}</AppText> : null}
            <View style={styles.mapLink}>
              <AppText variant="label2Bold" color={colors.textSecondary}>
                {t('history.showOnMap')}
              </AppText>
              <Ionicons name="chevron-forward" size={14} color={colors.textSecondary} />
            </View>
          </Pressable>
        </View>
      }
      renderSectionHeader={({ section }) => (
        <AppText variant="label1" color={colors.textSecondary} style={styles.sectionHeader}>
          {section.title}
        </AppText>
      )}
      renderItem={({ item }) => (
        <View style={styles.dayBlock}>
          {summary}
          {/* 대표 리포트 3차: 오늘 이동 기록을 누르면 경로가 보여야 합니다 → 지도 전체에 경로선을 그리는 이동경로 화면 */}
          <Pressable accessibilityRole="button" onPress={() => router.push(`/journey/route/${item.userId}`)} style={styles.stopsCard}>
            {item.stops.map((stop) => (
              <View key={stop.arrivedAt} style={styles.stop}>
                {/* 대표 리포트 82: 긴 주소는 줄바꿈하고 시각은 오른쪽에 그대로 (주소가 시각을 밀어내지 않게) */}
                <View style={styles.stopTexts}>
                  <AppText variant="body2Bold">{stop.placeName || stop.address}</AppText>
                  {stop.placeName ? (
                    <AppText variant="label1" color={colors.textSecondary}>
                      {stop.address}
                    </AppText>
                  ) : null}
                </View>
                <AppText variant="label2" color={colors.textSecondary} style={styles.stopTime}>
                  {formatTimeOfDay(stop.arrivedAt)}
                </AppText>
              </View>
            ))}
          </Pressable>
        </View>
      )}
    />
  );
}

const ON_SOS = '#0C0D0E';
const ON_SOS_SUB = '#5D676F';

const useStyles = makeStyles((colors) => ({
  container: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  tabs: { paddingHorizontal: layout.screenPadding, paddingVertical: 8 },
  loading: { marginTop: 40 },
  list: { paddingHorizontal: layout.screenPadding, paddingBottom: 24, gap: 6 },
  empty: { paddingVertical: 48 },
  sectionHeader: { marginTop: 12, marginBottom: 4 },
  eventCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  eventSos: { backgroundColor: '#F9D3CE' },
  eventIcon: { width: 28, height: 28 },
  newBadge: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.sm, backgroundColor: colors.sos },
  placeHeader: { gap: 12, paddingVertical: 12 },
  summaryRow: { flexDirection: 'row', alignItems: 'center' },
  visited: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 },
  pinIcon: { width: 28, height: 28 },
  dayBlock: { gap: 12 },
  periodCard: { gap: 8, borderRadius: radius.md, backgroundColor: colors.surface, padding: 14 },
  mapLink: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-end', gap: 2 },
  stopsCard: { borderRadius: radius.md, backgroundColor: colors.surface, paddingVertical: 8, paddingHorizontal: 20 },
  stop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 14 },
  stopTexts: { flex: 1, flexShrink: 1, minWidth: 0 },
  stopTime: { flexShrink: 0, paddingTop: 2 },
}));
