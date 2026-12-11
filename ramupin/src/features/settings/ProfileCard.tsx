import { Ionicons } from '@expo/vector-icons';
import * as Battery from 'expo-battery';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, StyleSheet, View } from 'react-native';

import { AppText, Avatar, BatteryBadge, Card } from '@/components/ui';
import { PLANS } from '@/features/plans/planCatalog';
import { useAuthStore } from '@/stores/authStore';
import { useColors } from '@/theme';

/** 피그마 설정 화면들 상단의 내 프로필 카드 (아바타·이름·ID·배터리 + QR 바로가기) */
export function ProfileCard({ onPress }: { onPress?: () => void }) {
  const colors = useColors();
  const { t } = useTranslation();
  const me = useAuthStore((s) => s.user);
  // 내 배터리는 폰에서 바로 읽습니다 (지도 화면과 같게). 서버 값은 마지막으로 올린 때의 것이라
  // 충전 중인데도 68% 처럼 옛날 값이 보였습니다 (10-12 실서버 시험)
  const deviceBattery = Battery.useBatteryLevel();
  if (!me) return null;
  const battery = deviceBattery >= 0 ? Math.round(deviceBattery * 100) : me.batteryLevel;
  // 내 등급 표시 (12-11 대표 에러리포트: 나의 등급이 나오지 않음). 누르면 내 플랜 화면
  const plan = PLANS.find((p) => p.id === me.plan);

  return (
    <Card onPress={onPress} style={styles.card}>
      <Avatar name={me.nickname} imageUrl={me.avatarUrl} online />
      <View style={styles.texts}>
        <AppText variant="listTitle">{me.nickname}</AppText>
        <AppText variant="caption" color="#878787">
          {t('settingsMenu.id', { id: me.publicId })}
        </AppText>
        {battery != null ? (
          <BatteryBadge level={battery} iconSize={16} textVariant="caption" textColor={colors.textSecondary} horizontal />
        ) : null}
      </View>
      {plan ? (
        <Pressable accessibilityRole="button" accessibilityLabel={plan.name} onPress={() => router.push('/plans/my-plan')} hitSlop={6}>
          <Image source={plan.mark} style={styles.planMark} />
        </Pressable>
      ) : null}
      <Pressable accessibilityRole="button" accessibilityLabel={t('friendAdd.myQr')} onPress={() => router.push('/friends/my-qr')} style={styles.qr}>
        <Ionicons name="qr-code" size={40} color={QR_GLYPH} />
      </Pressable>
    </Card>
  );
}

/**
 * QR 타일은 테마를 따라가지 않습니다. 밝은 바탕에 어두운 무늬여야
 * QR 로 읽히고, 다크 모드에서 흰 무늬가 되면 거의 안 보였습니다.
 */
const QR_TILE = 'rgba(255,255,255,0.92)';
const QR_GLYPH = '#0C0D0E';

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 8, minHeight: 78 },
  texts: { flex: 1 },
  planMark: { width: 48, height: 48, resizeMode: 'contain' },
  qr: {
    width: 57,
    height: 57,
    borderRadius: 2,
    backgroundColor: QR_TILE,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
