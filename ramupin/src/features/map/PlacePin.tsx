import { View } from 'react-native';

import { AppText } from '@/components/ui';
import { fontFamily, makeStyles } from '@/theme';

/** 알약 높이 + 꼬리 높이. 꼬리 끝이 안심존 가운데입니다 (anchor {x:0.5, y:1}) */
const PILL_HEIGHT = 30;
const TAIL = 7;
export const PLACE_PIN_HEIGHT = PILL_HEIGHT + TAIL;
export const PLACE_PIN_ANCHOR = { x: 0.5, y: 1 } as const;

/**
 * 안심존 핀 (피그마 v3.3 '핀 모양을 바꿔주세요' → 안심존 설정 화면 13037:11541).
 * 흰 바탕 둥근 알약 안에 굵은 이름. 아래 작은 꼬리 끝이 위치입니다.
 * 예전 모양: 검은 이름표 + 갈색 위치 핀
 */
export function PlacePin({ label, disabled }: { label?: string; disabled?: boolean }) {
  const styles = useStyles();
  return (
    <View style={[styles.wrap, disabled && styles.disabled]} collapsable={false}>
      <View style={styles.pill}>
        <AppText style={styles.text} numberOfLines={1} allowFontScaling={false}>
          {label || ' '}
        </AppText>
      </View>
      <View style={styles.tailBorder} />
      <View style={styles.tail} />
    </View>
  );
}

/** 피그마 값 (이름 핀·배지와 같은 색) */
const LINE = '#E5E5E5';
const INK = '#2E3438';

const useStyles = makeStyles((colors) => ({
  wrap: { alignItems: 'center', height: PLACE_PIN_HEIGHT },
  disabled: { opacity: 0.45 },
  pill: {
    height: PILL_HEIGHT,
    minWidth: 46,
    maxWidth: 160,
    paddingHorizontal: 12,
    borderRadius: PILL_HEIGHT / 2,
    borderWidth: 1,
    borderColor: LINE,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: { fontFamily: fontFamily.bold, fontSize: 15, lineHeight: 20, color: INK, includeFontPadding: false },
  // 꼬리: 회색 삼각형 위에 흰 삼각형을 1dp 올려 테두리처럼
  tailBorder: {
    position: 'absolute',
    top: PILL_HEIGHT - 1,
    width: 0,
    height: 0,
    borderLeftWidth: 7,
    borderRightWidth: 7,
    borderTopWidth: TAIL + 1,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderTopColor: LINE,
  },
  tail: {
    position: 'absolute',
    top: PILL_HEIGHT - 2,
    width: 0,
    height: 0,
    borderLeftWidth: 6,
    borderRightWidth: 6,
    borderTopWidth: TAIL,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderTopColor: colors.white,
  },
}));
