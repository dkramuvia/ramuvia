import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, Button, Switch, TimeWheels } from '@/components/ui';
import { ToastHost } from '@/components/ui/ToastHost';
import { speakTitleBody } from '@/features/notifications/dataOnlyPush';
import { makeStyles, radius, typography, useColors } from '@/theme';
import type { ScheduledMessage } from '@/types/models';
import { formatDate } from '@/utils/time';
import { useKeyboardPadding } from '@/utils/useKeyboardPadding';

type Draft = Omit<ScheduledMessage, 'id'> & { id?: string };

interface ScheduleEditorProps {
  visible: boolean;
  initial: Draft | null;
  onCancel: () => void;
  onSave: (draft: Draft) => void;
  /** 저장 중이면 버튼을 잠급니다 (두 번 눌러 두 번 저장되지 않게) */
  saving?: boolean;
}

/**
 * 피그마: 예약 메시지 추가/수정 팝업 (283:29640)
 * 날짜·시간 선택기는 네이티브 모듈 없이 JS 로 구성 (재빌드 불필요)
 * WBS 4.2·8.2: TTS 로 읽어주기, 미리 듣기
 */
export function ScheduleEditor({ visible, initial, onCancel, onSave, saving }: ScheduleEditorProps) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [date, setDate] = useState(new Date());
  const [tts, setTts] = useState(true);
  const [daily, setDaily] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const [bodyFocused, setBodyFocused] = useState(false);
  // 대표 리포트(12-07): 안드로이드에서 내용 칸을 누르면 키보드가 칸을 덮어 글자가 안 보였습니다.
  // 화면 끝까지 그리는 모드(edge-to-edge)와 Modal 에서는 창이 줄어들지 않아, 키보드 높이만큼 직접 띄웁니다
  const keyboard = useKeyboardPadding();
  const androidKeyboard = Platform.OS === 'android' ? keyboard : 0;

  // 내용 칸은 아래쪽에 있어, 키보드가 올라오면 끝까지 내려 칸이 보이게 합니다
  useEffect(() => {
    if (!bodyFocused || keyboard <= 0) return;
    const timer = setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 50);
    return () => clearTimeout(timer);
  }, [bodyFocused, keyboard]);

  useEffect(() => {
    if (!initial) return;
    setTitle(initial.title);
    setBody(initial.body);
    setDate(new Date(initial.scheduledAt));
    setTts(initial.tts);
    setDaily(initial.repeat === 'daily');
  }, [initial]);

  const setTime = (hours24: number, minutes: number) => {
    const next = new Date(date);
    next.setHours(hours24, minutes, 0, 0);
    setDate(next);
  };

  // 매일 반복은 날짜가 없습니다. 오늘 시각이 지났으면 서버가 내일부터 보냅니다
  const hasText = !!title.trim() && !!body.trim();
  const inFuture = daily || date.getTime() > Date.now();
  const canSave = hasText && inFuture && !saving;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.backdrop, androidKeyboard > 0 && { paddingBottom: androidKeyboard }]}>
        <View style={styles.sheet}>
          {/* 내용이 길면 이 부분만 스크롤하고 저장·취소 버튼은 늘 보이게 */}
          <ScrollView ref={scrollRef} style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <Field label={t('scheduled.title')}>
              <TextInput value={title} onChangeText={setTitle} maxLength={20} style={styles.input} placeholderTextColor={colors.textPlaceholder} />
            </Field>
            {/* 대표 리포트 10: 날짜 없이 매일 같은 시각 (복약 알림) */}
            <View style={styles.ttsRow}>
              <View style={styles.flex}>
                <AppText variant="body2Bold">{t('scheduled.repeatDaily')}</AppText>
                <AppText variant="caption" color={colors.textTertiary}>
                  {t('scheduled.repeatDailyDesc')}
                </AppText>
              </View>
              <Switch
                value={daily}
                onValueChange={(on) => {
                  setDaily(on);
                  if (!on) return;
                  // 날짜는 오늘로. 시각만 의미가 있습니다
                  const next = new Date();
                  next.setHours(date.getHours(), date.getMinutes(), 0, 0);
                  setDate(next);
                }}
                accessibilityLabel={t('scheduled.repeatDaily')}
              />
            </View>
            {daily ? null : (
              <Calendar
                value={date}
                onChange={(d) => {
                  const next = new Date(d);
                  next.setHours(date.getHours(), date.getMinutes(), 0, 0);
                  setDate(next);
                }}
              />
            )}

            <AppText variant="label1Bold">{t('scheduled.time')}</AppText>
            <TimeWheels hours24={date.getHours()} minutes={date.getMinutes()} onChange={setTime} />

            {/* 대표 리포트 22: 제목 → 달력·시간 → 내용 순서 */}
            <Field label={t('scheduled.body')}>
              <TextInput
                value={body}
                onChangeText={setBody}
                onFocus={() => setBodyFocused(true)}
                onBlur={() => setBodyFocused(false)}
                maxLength={200}
                multiline
                textAlignVertical="top"
                style={[styles.input, styles.multiline]}
                placeholderTextColor={colors.textPlaceholder}
              />
            </Field>

            <View style={styles.ttsRow}>
              <AppText variant="body2Bold" style={styles.flex}>
                {t('scheduled.tts')}
              </AppText>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('scheduled.preview')}
                disabled={!body.trim()}
                onPress={() => speakTitleBody(title, body)}
                style={styles.preview}
              >
                <Ionicons name="volume-high" size={18} color={colors.primary} />
                <AppText variant="label2" color={colors.primary}>
                  {t('scheduled.preview')}
                </AppText>
              </Pressable>
              <Switch value={tts} onValueChange={setTts} accessibilityLabel={t('scheduled.tts')} />
            </View>
          </ScrollView>

          {/* 화면 끝까지 그리는 안드로이드(edge-to-edge)에서 버튼이 하단 탐색 막대에 가려졌습니다 */}
          <View style={[styles.buttons, { paddingBottom: 16 + (androidKeyboard > 0 ? 0 : insets.bottom) }]}>
            <Button label={t('scheduled.cancel')} variant="white" onPress={onCancel} style={[styles.flex, styles.cancel]} />
            <Button
              label={t('scheduled.save')}
              disabled={!canSave}
              // 왜 저장이 안 되는지 알려 줍니다. 시각이 지난 메시지를 고칠 때 아무 반응이 없었습니다 (12-04 A32 리포트 E-05)
              disabledHint={saving ? undefined : !hasText ? t('scheduled.needText') : !inFuture ? t('scheduled.pastTime') : undefined}
              onPress={() =>
                initial && onSave({ ...initial, title: title.trim(), body: body.trim(), scheduledAt: date.toISOString(), tts, repeat: daily ? 'daily' : 'none' })
              }
              style={styles.flex}
            />
          </View>
        </View>
      </KeyboardAvoidingView>
      {/* 안드로이드 Modal 은 따로 뜬 창이라 앱 아래의 ToastHost 가 가려집니다. 저장 실패 이유가 보이게 여기에도 둡니다 */}
      <ToastHost />
    </Modal>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.field}>
      <AppText variant="label1Bold">{label}</AppText>
      {children}
    </View>
  );
}

function Calendar({ value, onChange }: { value: Date; onChange: (date: Date) => void }) {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const WEEK = t('scheduled.weekdays', { returnObjects: true }) as string[];
  const [month, setMonth] = useState(new Date(value.getFullYear(), value.getMonth(), 1));
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const cells = useMemo(() => {
    const first = new Date(month);
    const start = new Date(first);
    start.setDate(1 - first.getDay());
    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return d;
    });
  }, [month]);

  const shift = (delta: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + delta, 1));

  return (
    <View style={styles.calendar}>
      <View style={styles.calendarHeader}>
        <Pressable accessibilityRole="button" onPress={() => shift(-1)} style={styles.monthButton} hitSlop={8}>
          <Ionicons name="arrow-back" size={18} color={colors.text} />
        </Pressable>
        <AppText variant="body1Bold">{formatDate(month, 'yearMonth')}</AppText>
        <Pressable accessibilityRole="button" onPress={() => shift(1)} style={styles.monthButton} hitSlop={8}>
          <Ionicons name="arrow-forward" size={18} color={colors.text} />
        </Pressable>
      </View>
      <View style={styles.week}>
        {WEEK.map((w) => (
          <AppText key={w} variant="label2" color={colors.textTertiary} align="center" style={styles.cell}>
            {w}
          </AppText>
        ))}
      </View>
      {/* 한 주씩 줄로 그립니다. 칸 너비를 100/7% 로 감싸 늘어놓으면 반올림으로 한 줄에 6칸만 들어가 요일이 밀렸습니다 */}
      {Array.from({ length: 6 }, (_, row) => (
        <View key={row} style={styles.week}>
          {cells.slice(row * 7, row * 7 + 7).map((d) => {
            const inMonth = d.getMonth() === month.getMonth();
            const past = d < today;
            const selected = d.toDateString() === value.toDateString();
            return (
              <Pressable
                key={d.toISOString()}
                accessibilityRole="button"
                accessibilityState={{ selected, disabled: past }}
                disabled={past}
                onPress={() => onChange(d)}
                style={[styles.cell, styles.day, selected && styles.daySelected]}
              >
                <AppText variant="label1" color={selected ? colors.white : past || !inMonth ? colors.textMuted : colors.textStrong}>
                  {d.getDate()}
                </AppText>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '92%', flexShrink: 1, borderTopLeftRadius: 20, borderTopRightRadius: 20, backgroundColor: colors.popup },
  scroll: { flexShrink: 1 },
  body: { padding: 20, gap: 16 },
  flex: { flex: 1 },
  field: { gap: 8 },
  input: {
    minHeight: 52,
    paddingHorizontal: 12,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    ...typography.body2,
    color: colors.text,
  },
  multiline: { height: 96, paddingTop: 12 },
  calendar: { gap: 8 },
  calendarHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  monthButton: { width: 28, height: 28, borderRadius: 14, borderWidth: 1, borderColor: colors.surfaceStrong, alignItems: 'center', justifyContent: 'center' },
  week: { flexDirection: 'row' },
  cell: { flex: 1 },
  day: { height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: radius.xs },
  daySelected: { backgroundColor: colors.primaryLight },
  ttsRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  preview: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  buttons: { flexDirection: 'row', gap: 12, paddingHorizontal: 20, paddingTop: 8 },
  cancel: { borderWidth: 1, borderColor: colors.border },
}));
