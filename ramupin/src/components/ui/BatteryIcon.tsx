import { View } from 'react-native';

/**
 * 배터리 6단계 (피그마 v3.3 대표 요청: 친구 배터리가 바뀌면 아이콘도 바뀌게).
 * 0% · 1~20% · 21~49% · 50~60% · 61~99% · 100% → 0~5 칸
 */
export function batteryStep(level: number): 0 | 1 | 2 | 3 | 4 | 5 {
  if (level <= 0) return 0;
  if (level <= 20) return 1;
  if (level <= 49) return 2;
  if (level <= 60) return 3;
  if (level < 100) return 4;
  return 5;
}

/** 1칸(20% 이하)부터 빨간색 */
export const isBatteryLow = (level: number) => batteryStep(level) <= 1;

interface BatteryIconProps {
  level: number;
  /** 긴 쪽 길이 */
  size: number;
  /** 테두리·꼭지 색 */
  outline: string;
  fill: string;
  lowFill: string;
  /** 세로(친구 목록) 또는 가로(지도 배지) */
  vertical?: boolean;
}

/** 배터리 모양. 단계만큼 칸을 채웁니다 */
export function BatteryIcon({ level, size, outline, fill, lowFill, vertical = false }: BatteryIconProps) {
  const step = batteryStep(level);
  const color = step <= 1 ? lowFill : fill;
  const long = size * 0.82;
  const short = size * 0.46;
  const cap = { long: size * 0.08, short: short * 0.45 };
  const border = Math.max(1, size * 0.07);
  const filled = `${step * 20}%` as const;

  return (
    <View
      style={{
        width: vertical ? short : size,
        height: vertical ? size : short,
        flexDirection: vertical ? 'column-reverse' : 'row',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <View
        style={{
          width: vertical ? short : long,
          height: vertical ? long : short,
          borderWidth: border,
          borderColor: outline,
          borderRadius: size * 0.1,
          padding: border * 0.8,
          flexDirection: vertical ? 'column-reverse' : 'row',
        }}
      >
        <View style={vertical ? { height: filled, backgroundColor: color, borderRadius: 1 } : { width: filled, backgroundColor: color, borderRadius: 1 }} />
      </View>
      <View
        style={{
          width: vertical ? cap.short : cap.long,
          height: vertical ? cap.long : cap.short,
          backgroundColor: outline,
          borderRadius: 1,
        }}
      />
    </View>
  );
}
