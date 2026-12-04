import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { StatusBar } from 'expo-status-bar';
import { router } from 'expo-router';
import { useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { billingApi } from '@/api/endpoints/billing';
import { PurchaseCancelled } from '@/features/billing/googlePlay';
import { AppText } from '@/components/ui';
import { BillingToggle } from '@/features/plans/BillingToggle';
import { PLAN_NAMES } from '@/features/policy/policies';
import { useAuthStore } from '@/stores/authStore';
import { makeStyles, useColors } from '@/theme';
import { showToast } from '@/utils/toast';

const BENEFITS: { key: string; icon: ComponentProps<typeof Ionicons>['name'] }[] = [
  { key: 'trialSpeed', icon: 'flash' },
  { key: 'trialHide', icon: 'eye-off' },
  { key: 'trialNoAds', icon: 'ban' },
];

/**
 * 피그마: 1개월 무료 체험 (360:19858 / 가입 흐름 360:19918)
 * WBS 5.2: 무료 사용자도 처음 1개월은 프리미엄 혜택, 이후 기본 등급
 * TODO(7단계): 스토어 구독의 무료 체험 기간(introductory offer)으로 구현
 */
export default function FreeTrialScreen() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const updateUser = useAuthStore((s) => s.updateUser);
  const [yearly, setYearly] = useState(true);
  const [pending, setPending] = useState(false);

  const start = async () => {
    setPending(true);
    try {
      const result = await billingApi.purchase({ kind: 'freeTrial', yearly }, useAuthStore.getState().user?.id);
      if (result.planId) updateUser({ plan: result.planId });
      showToast(t('plans.done', { name: PLAN_NAMES.platinum }));
      router.back();
    } catch (e) {
      // 결제창을 닫은 것은 오류가 아닙니다
      if (e instanceof PurchaseCancelled) return;
      showToast(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(false);
    }
  };

  return (
    <LinearGradient colors={['#F8C9E8', '#C9B6FF']} style={styles.flex}>
      {/* 늘 밝은 화면이라 시계·배터리는 검은 글자로 (테마를 따라가면 다크에서 안 보입니다) */}
      <StatusBar style="dark" />
      <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('common.close')} onPress={() => router.back()} hitSlop={8} style={styles.close}>
          <Ionicons name="close" size={26} color={ON_LIGHT} />
        </Pressable>
        <ScrollView contentContainerStyle={styles.content}>
          <AppText variant="title2" color={ON_LIGHT} align="center" style={styles.headline}>
            {t('plans.trialHeadline')}
          </AppText>
          <View style={styles.heroIcon}>
            <Ionicons name="gift" size={110} color="#FF5A6E" />
          </View>

          <View style={styles.sheet}>
            <View style={styles.benefits}>
              {BENEFITS.map((b) => (
                <View key={b.key} style={styles.benefit}>
                  <LinearGradient colors={['#FFD3F1', '#C7B8FF']} style={styles.benefitIcon}>
                    <Ionicons name={b.icon} size={30} color={colors.white} />
                  </LinearGradient>
                  <AppText variant="label1Bold" color={ON_LIGHT} align="center">
                    {t(`plans.${b.key}`)}
                  </AppText>
                </View>
              ))}
            </View>

            <View style={styles.outline}>
              <BillingToggle yearly={yearly} onChange={setYearly} labels={[t('plans.monthly'), t('plans.yearly')]} />
            </View>
            <View style={[styles.outline, styles.price]}>
              <AppText variant="label1" color={ON_LIGHT}>
                {t('plans.trialPrice')}
              </AppText>
            </View>

            <Pressable accessibilityRole="button" disabled={pending} onPress={start}>
              <LinearGradient colors={['#F99BD9', '#A48BFF']} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={[styles.cta, pending && styles.dim]}>
                <AppText variant="headline" color={colors.white}>
                  {t('plans.trialStart')}
                </AppText>
              </LinearGradient>
            </Pressable>
            <AppText variant="caption" color={ON_LIGHT_SUB} align="center">
              {t('plans.trialNotice')}
            </AppText>
          </View>
        </ScrollView>
      </SafeAreaView>
    </LinearGradient>
  );
}

/**
 * 이 화면은 **라이트에서도 다크에서도 파스텔 그라데이션 위의 흰 시트**입니다.
 * 늘 밝은 배경이라 글자는 테마를 따라가면 안 됩니다 (다크에서 흰 글자가 되어 사라집니다).
 */
const ON_LIGHT = '#0C0D0E';
const ON_LIGHT_SUB = '#5D676F';

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  close: { position: 'absolute', top: 56, right: 20, zIndex: 2 },
  content: { flexGrow: 1, paddingTop: 48 },
  headline: { paddingHorizontal: 24 },
  heroIcon: { alignItems: 'center', paddingVertical: 36 },
  sheet: { flex: 1, borderTopLeftRadius: 32, borderTopRightRadius: 32, backgroundColor: colors.white, padding: 16, gap: 16 },
  // 혜택 칸·가격 줄도 흰 시트 위라 늘 밝은 회색이어야 합니다
  benefits: { flexDirection: 'row', gap: 10 },
  benefit: { flex: 1, height: 150, borderRadius: 12, backgroundColor: '#EFF0F2', alignItems: 'center', justifyContent: 'center', gap: 16 },
  benefitIcon: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
  outline: { borderRadius: 28, borderWidth: 2, borderColor: '#D7A4F5', padding: 2 },
  price: { height: 48, alignItems: 'center', justifyContent: 'center', backgroundColor: '#E3E6E8' },
  cta: { height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  dim: { opacity: 0.6 },
}));
