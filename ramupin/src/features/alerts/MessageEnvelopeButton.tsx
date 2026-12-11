import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Animated, Easing, Pressable, View } from 'react-native';

import { useMessageStore } from './messageStore';
import { AppText } from '@/components/ui';
import { makeStyles, useColors } from '@/theme';

/**
 * 지도 위 편지 아이콘: 읽지 않은 예약 메시지·안심존 알림이 있으면 흔들립니다. 누르면 내용 창 (12-11 대표 에러리포트).
 * 피그마에는 회전하는 편지 GIF 가 있습니다. TODO: 그 이미지를 받으면 아이콘을 바꿉니다
 */
export function MessageEnvelopeButton() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const count = useMessageStore((s) => s.unread.length);
  const open = useMessageStore((s) => s.open);
  const [wobble] = useState(() => new Animated.Value(0));
  const visible = count > 0 && !open;

  useEffect(() => {
    if (!visible) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(wobble, { toValue: 1, duration: 600, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(wobble, { toValue: -1, duration: 600, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [visible, wobble]);

  if (!visible) return null;
  const rotate = wobble.interpolate({ inputRange: [-1, 1], outputRange: ['-12deg', '12deg'] });

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('incoming.openEnvelope')}
      onPress={() => useMessageStore.getState().openPopup()}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      <Animated.View style={{ transform: [{ rotate }] }}>
        <Ionicons name="mail-unread" size={34} color={colors.primary} />
      </Animated.View>
      <View style={styles.badge}>
        <AppText variant="microBold" color={colors.white}>
          {count > 9 ? '9+' : String(count)}
        </AppText>
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  button: {
    width: 60,
    height: 60,
    borderRadius: 30,
    marginTop: 4,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    elevation: 6,
    shadowColor: colors.black,
    shadowOpacity: 0.15,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  pressed: { opacity: 0.7 },
  badge: {
    position: 'absolute',
    top: 2,
    right: 2,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.sos,
  },
}));
