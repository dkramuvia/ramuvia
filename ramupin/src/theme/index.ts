export { colors } from './colors';
export { typography, fontFamily, fontAssets, type TypographyName } from './typography';

export const spacing = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export const radius = {
  xs: 8,
  sm: 12,
  md: 14, // 리스트 카드
  lg: 20, // 요청 카드
  full: 999,
} as const;

/** 피그마 기준 화면 치수 (iPhone 17, 402pt) */
export const layout = {
  screenPadding: 20,
  headerHeight: 48,
  // 하단 메뉴 높이 (안전 영역 제외). 12-11 대표 요청으로 납작한 막대가 되며 70 → 52
  tabBarHeight: 52,
} as const;

// 다크 모드 (피그마 2026-09-28). 색이 들어가는 스타일은 makeStyles 로 만듭니다
export * from './palettes';
export * from './useTheme';

// 지도 위에 얹는 것들은 앱 화면 색이 아니라 지도 밝기를 따라갑니다
export * from './mapOverlay';
