import BottomSheet, { BottomSheetScrollView, type BottomSheetHandleProps } from '@gorhom/bottom-sheet';
import { useFocusEffect } from 'expo-router';
import { forwardRef, useCallback, useImperativeHandle, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { BackHandler, Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';

import { makeStyles } from '@/theme';

interface SnapSheetProps {
  /** 멈출 높이들 (작은 것부터). 숫자는 px, 문자열은 '55%' 처럼 화면 비율 */
  snapPoints: Array<number | string>;
  /** 처음 멈춰 있을 위치 (snapPoints 순번). 기본은 가장 높이 */
  initialIndex?: number;
  /** 시트 아래에 고정된 영역 높이 (하단 탭 등). 시트가 그 위에서 멈춤 */
  bottomInset?: number;
  /** 손잡이 위아래 여백을 줄입니다. 접었을 때 한 줄만 보이게 할 때 (지도, 대표 리포트 2차 106) */
  compactHandle?: boolean;
  /**
   * 손잡이를 시트 위에 얹은 작은 탭으로 그립니다 (피그마 v3.1 공용 컨트롤, 지도).
   * 접힌 높이를 탭 높이(21)로 두면 메뉴 막대 위에 탭만 보이고, 올리면 시트가 나옵니다
   */
  tabHandle?: boolean;
  /** 손잡이 아래 고정 헤더 (여기를 끌어도 시트가 움직임) */
  header?: ReactNode;
  /** 시트 윗변에 붙어 함께 움직이는 영역 (이동 상태 칩, 광고 배너 등) */
  above?: ReactNode;
  /** 스냅 위치가 바뀔 때 (지도 여백 조정 등) */
  onIndexChange?: (index: number) => void;
  /**
   * 화면이 보이는 동안 시트가 펼쳐져 있으면 안드로이드 뒤로가기는 시트만 접습니다 (가장 낮은 높이로).
   * 펼친 채 뒤로가기를 누르면 앱이 닫히고, 돌아오면 시트가 그대로 열려 있었습니다 (12-04 A32 리포트 E-06)
   */
  collapseOnBack?: boolean;
  /** 스크롤 내용은 SheetScrollView 로 감싸야 끝까지 스크롤한 뒤 시트가 이어서 움직입니다 */
  children: ReactNode;
}

/**
 * 끌어서 올리고 내리는 바텀시트 (WBS 4.6 부드러운 슬라이딩).
 * 놓으면 가까운 높이로 스냅되고, 빠르게 튕기면 그 방향으로 이동합니다.
 * 내용을 맨 위까지 스크롤한 상태에서 더 내리면 시트가 내려갑니다. 손잡이를 누르면 펼침/접힘 전환.
 * 부모 View 전체 영역을 기준으로 바닥에 붙습니다 (부모는 화면 전체 크기여야 함).
 */
/** 화면에서 시트를 직접 움직일 때 (예: 갤러리에서 그룹을 고르면 접기) */
export interface SnapSheetHandle {
  snapToIndex: (index: number) => void;
}

export const SnapSheet = forwardRef<SnapSheetHandle, SnapSheetProps>(function SnapSheet(
  { snapPoints, initialIndex, bottomInset = 0, compactHandle, tabHandle, header, above, onIndexChange, collapseOnBack, children },
  ref,
) {
  const styles = useStyles();
  const { t } = useTranslation();
  const sheetRef = useRef<BottomSheet>(null);
  const lastIndex = snapPoints.length - 1;
  const index = useRef(initialIndex ?? lastIndex);
  // 시트 윗변의 화면 y 좌표
  const position = useSharedValue(0);

  const aboveStyle = useAnimatedStyle(() => ({ transform: [{ translateY: position.value }] }));

  useImperativeHandle(ref, () => ({ snapToIndex: (i: number) => sheetRef.current?.snapToIndex(i) }), []);

  useFocusEffect(
    useCallback(() => {
      if (!collapseOnBack) return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (index.current <= 0) return false;
        sheetRef.current?.snapToIndex(0);
        return true;
      });
      return () => sub.remove();
    }, [collapseOnBack]),
  );

  const Handle = useCallback(
    (_props: BottomSheetHandleProps) => (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('a11y.sheetHandle')}
        onPress={() => sheetRef.current?.snapToIndex(index.current === lastIndex ? 0 : lastIndex)}
        style={tabHandle ? styles.tabArea : [styles.grabberArea, compactHandle && styles.grabberAreaCompact]}
      >
        {tabHandle ? (
          <View style={styles.tab}>
            <View style={styles.tabGrabber} />
          </View>
        ) : (
          <View style={styles.grabber} />
        )}
      </Pressable>
    ),
    [lastIndex, compactHandle, tabHandle, t],
  );

  return (
    <>
      {above ? (
        <Animated.View pointerEvents="box-none" style={[styles.aboveAnchor, aboveStyle]}>
          <View pointerEvents="box-none" style={styles.above}>
            {above}
          </View>
        </Animated.View>
      ) : null}
      <BottomSheet
        ref={sheetRef}
        index={initialIndex ?? lastIndex}
        snapPoints={snapPoints}
        enableDynamicSizing={false}
        bottomInset={bottomInset}
        animatedPosition={position}
        overDragResistanceFactor={6}
        handleComponent={Handle}
        // 탭 손잡이일 때는 손잡이 뒤가 비어 있어야 해서 바탕을 아래 내용에만 깝니다
        backgroundStyle={tabHandle ? styles.clear : styles.background}
        style={tabHandle ? undefined : styles.shadow}
        // 라이브러리 기본값은 시트 전체를 'Bottom Sheet' 한 덩어리로 읽어, 안의 버튼을 하나씩 못 고릅니다 (12-04 A32 리포트 12)
        accessible={false}
        onChange={(next) => {
          index.current = next;
          onIndexChange?.(next);
        }}
      >
        {tabHandle ? (
          <View style={[styles.background, styles.shadow, styles.body]}>
            {header}
            {children}
          </View>
        ) : (
          <>
            {header}
            {children}
          </>
        )}
      </BottomSheet>
    </>
  );
});

/** 시트 안의 스크롤 영역 */
export const SheetScrollView = BottomSheetScrollView;

const useStyles = makeStyles((colors) => ({
  aboveAnchor: { position: 'absolute', top: 0, left: 0, right: 0, height: 0 },
  above: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  background: { borderTopLeftRadius: 20, borderTopRightRadius: 20, backgroundColor: colors.background },
  shadow: {
    elevation: 8,
    shadowColor: colors.black,
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: -2 },
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
  },
  grabberArea: { paddingVertical: 12, alignItems: 'center' },
  grabberAreaCompact: { paddingVertical: 6 },
  grabber: { width: 58, height: 4, borderRadius: 2, backgroundColor: '#B9B9B9' },
  clear: { backgroundColor: 'transparent' },
  body: { flex: 1 },
  // 피그마 'Header' 471×50 → 199×21, 흰 40% · 테두리 #C9C4C4, 손잡이 290×20 → 122×8 (#141414 50%)
  tabArea: { alignItems: 'center' },
  tab: {
    width: 199,
    height: 21,
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: '#C9C4C4',
    backgroundColor: 'rgba(255,255,255,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabGrabber: { width: 122, height: 8, borderRadius: 4, backgroundColor: 'rgba(20,20,20,0.5)' },
}));
