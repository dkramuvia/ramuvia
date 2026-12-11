import { View } from 'react-native';

import { AppText } from './AppText';
import { BatteryIcon } from './BatteryIcon';
import { makeStyles, type TypographyName, useColors } from '@/theme';

interface BatteryBadgeProps {
  level: number; // 0~100
  /** 20 = 친구 리스트, 12 = 프로필 카드 */
  iconSize?: number;
  textVariant?: TypographyName;
  textColor?: string;
  showLabel?: boolean;
  /** 가로 배터리 (지도 배지와 같은 모양). 12-11 대표: 프로필 카드의 세로 배터리가 안 예쁨 */
  horizontal?: boolean;
}

/** 세로 배터리 아이콘 + 퍼센트 */
export function BatteryBadge({
  level,
  iconSize = 20,
  textVariant = 'microBold',
  textColor,
  showLabel = true,
  horizontal = false,
}: BatteryBadgeProps) {
  const styles = useStyles();
  const colors = useColors();
  const clamped = Math.max(0, Math.min(100, Math.round(level)));

  return (
    <View style={styles.row}>
      {/* 6단계 아이콘 (피그마 v3.3). 칸 수는 BatteryIcon batteryStep */}
      <BatteryIcon level={clamped} size={iconSize} outline={colors.textStrong} fill={colors.battery} lowFill={colors.batteryLow} vertical={!horizontal} />
      {showLabel ? (
        <AppText variant={textVariant} color={textColor}>
          {clamped}%
        </AppText>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  row: { flexDirection: 'row', alignItems: 'center', gap: 2 },
}));
