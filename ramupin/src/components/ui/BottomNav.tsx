import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { layout, useColors } from '@/theme';

export type TabName = 'gallery' | 'map' | 'people';

/**
 * 하단 네비게이션 순서: Gallery / Map / People. 아이콘만 (글자 없음)
 */
const TABS: { name: TabName; icon: number }[] = [
  { name: 'gallery', icon: require('../../../assets/icons/tab-gallery.png') },
  { name: 'map', icon: require('../../../assets/icons/tab-map.png') },
  { name: 'people', icon: require('../../../assets/icons/tab-people.png') },
];

/**
 * 12-11 대표 에러리포트 ('하단메뉴 스타일 변경, 내정보 크게, 나머지 아이콘들을 작게'):
 * 떠 있는 둥근 유리 막대 대신 화면 맨 아래 납작한 막대에 작은 선 아이콘. 고른 탭만 진하게.
 * 예전(피그마 v3.1 Glass Tab Bar): 막대 56, 아래 10, 알약 104×42, 아이콘 30
 */
const ICON = 24;

interface BottomNavProps {
  active: TabName;
  /** 탭 네비게이터 안에서 쓸 때 전달. 없으면 하위 화면에서 해당 탭으로 되돌아갑니다. */
  onPressTab?: (name: TabName) => void;
  /** 예전 유리 막대의 바탕 불투명도. 납작한 막대로 바꾼 뒤로는 쓰지 않습니다 (부르는 쪽 호환) */
  opacity?: number;
}

export function BottomNav({ active, onPressTab }: BottomNavProps) {
  const { t } = useTranslation();
  const colors = useColors();
  const insets = useSafeAreaInsets();

  const handlePress = (name: TabName) => {
    if (onPressTab) onPressTab(name);
    else router.dismissTo(`/${name}`);
  };

  return (
    <View
      style={[
        styles.bar,
        { height: layout.tabBarHeight + insets.bottom, paddingBottom: insets.bottom, backgroundColor: colors.surface, borderTopColor: colors.surfaceStrong },
      ]}
    >
      {TABS.map((tab) => {
        const selected = tab.name === active;
        return (
          <Pressable
            key={tab.name}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={t(`tabs.${tab.name}`)}
            onPress={() => handlePress(tab.name)}
            style={styles.item}
          >
            {/* 아이콘 그림은 흰 선이라 색을 입혀 씁니다 */}
            <Image source={tab.icon} style={[styles.icon, { tintColor: selected ? colors.text : colors.textTertiary }]} />
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'stretch', borderTopWidth: StyleSheet.hairlineWidth },
  item: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  icon: { width: ICON, height: ICON },
});
