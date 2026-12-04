import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from './AppText';
import { layout, useColors } from '@/theme';

interface HeaderProps {
  title?: string;
  /** 기본값: 뒤로 갈 화면이 있으면 표시 */
  showBack?: boolean;
  onBack?: () => void;
  /** 왼쪽 버튼 모양. close = X (모달처럼 띄운 화면, 예: 갤러리 새로운 사진) */
  backIcon?: 'back' | 'close';
  right?: ReactNode;
}

/** 피그마 상단 바: 높이 48, 뒤로가기 48x48 영역, 가운데 제목 (SUIT 16 bold) */
export function Header({ title, showBack = router.canGoBack(), onBack, backIcon = 'back', right }: HeaderProps) {
  const colors = useColors();
  const { t } = useTranslation();
  return (
    <View style={styles.container}>
      <AppText variant="body1Bold" align="center" numberOfLines={1} style={styles.title}>
        {title}
      </AppText>
      {showBack ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(backIcon === 'close' ? 'a11y.close' : 'a11y.back')}
          hitSlop={4}
          onPress={onBack ?? (() => router.back())}
          style={styles.side}
        >
          <Ionicons name={backIcon === 'close' ? 'close' : 'chevron-back'} size={24} color={colors.text} />
        </Pressable>
      ) : (
        <View style={styles.side} />
      )}
      <View style={[styles.side, styles.right]}>{right}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    height: layout.headerHeight,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { position: 'absolute', left: 64, right: 64 },
  side: { minWidth: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  right: { paddingRight: 12, alignItems: 'flex-end' },
});
