import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { friendsApi } from '@/api';
import { AppText, Avatar, Button } from '@/components/ui';
import { RequestSentPopup } from '@/features/friends/RequestSentPopup';
import { parseFriendQr } from '@/features/friends/qr';
import { useSendFriendRequest } from '@/features/friends/queries';
import { blockedRequestReason } from '@/features/friends/relation';
import { layout, makeStyles, radius, useColors } from '@/theme';
import type { FoundUser } from '@/types/models';
import { formatRelativeTime } from '@/utils/time';
import { showToast } from '@/utils/toast';

const FRAME_SIZE = 288;

/** 피그마: QR스캔 친구추가 (283:23362 / 손전등 283:23421 / 인식 결과 283:23476) */
export default function QrScanScreen() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const [permission, requestPermission] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const [found, setFound] = useState<FoundUser | null>(null);
  // 친구 요청을 보낼 때 같이 넘깁니다. 서버가 요청을 만든 뒤 이 토큰을 버립니다
  const [qrToken, setQrToken] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  // 같은 코드를 연속으로 여러 번 읽지 않도록 잠금
  const scanning = useRef(true);
  const send = useSendFriendRequest();

  const onScanned = async ({ data }: BarcodeScanningResult) => {
    if (!scanning.current) return;
    scanning.current = false;
    // QR 에는 사용자 ID 가 아니라 서버가 발급한 3분짜리 토큰이 들어 있습니다 (WBS 3.6)
    const token = parseFriendQr(data);
    if (!token) {
      showToast(t('friendAdd.invalidQr'));
      setTimeout(() => (scanning.current = true), 1500);
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    const user = await friendsApi.findByQr(token).catch(() => null);
    const blocked = user ? blockedRequestReason(user) : 'friendAdd.qrExpired';
    if (!user || blocked) {
      showToast(t(blocked ?? 'friendAdd.qrExpired'));
      setTimeout(() => (scanning.current = true), 1500);
      return;
    }
    setQrToken(token);
    setFound(user);
  };

  const rescan = () => {
    setFound(null);
    scanning.current = true;
  };

  return (
    <View style={styles.container}>
      {permission?.granted ? (
        <CameraView
          style={StyleSheet.absoluteFill}
          facing="back"
          enableTorch={torch}
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={found ? undefined : onScanned}
        />
      ) : null}
      <View style={styles.dim} pointerEvents="none" />

      <SafeAreaView style={styles.overlay} edges={['top', 'bottom']}>
        <HeaderOnDark title={t('friendAdd.scanTitle')} />

        <View style={styles.center}>
          <AppText variant="body1" color={colors.white} align="center">
            {t('friendAdd.scanGuide')}
          </AppText>
          <View style={styles.frame}>
            {!permission?.granted ? (
              <View style={styles.permission}>
                <AppText variant="label1" color={colors.text}>
                  {t('friendAdd.cameraDenied')}
                </AppText>
                <Button label={t('friendAdd.allowCamera')} variant="dark" size="sm" onPress={requestPermission} />
              </View>
            ) : null}
          </View>
          {/* 기획: 손전등 버튼 → 휴대폰 후면 플래시 */}
          <Pressable
            accessibilityRole="switch"
            accessibilityState={{ checked: torch }}
            accessibilityLabel={t('friendAdd.flash')}
            onPress={() => setTorch((v) => !v)}
            style={[styles.torch, torch && styles.torchOn]}
          >
            <Ionicons name={torch ? 'flashlight' : 'flashlight-outline'} size={24} color={torch ? colors.textStrong : colors.white} />
          </Pressable>
        </View>

        {!found ? (
          <View style={styles.bottom}>
            <Button label={t('friendAdd.showMyQr')} variant="white" size="lg" onPress={() => router.replace('/friends/my-qr')} />
          </View>
        ) : null}
      </SafeAreaView>

      {found ? (
        <View style={styles.sheet}>
          <View style={styles.grabber} />
          {/* 피그마 v3.1 (7110:24224): 찾았다는 제목과 안내를 위에 둡니다 */}
          <AppText variant="body1Bold" color={colors.textStrong} align="center">
            {t('friendAdd.foundTitle')}
          </AppText>
          <AppText variant="label2" color={colors.textSecondary} align="center" style={styles.foundDesc}>
            {t('friendAdd.foundDesc')}
          </AppText>
          <View style={styles.resultRow}>
            <Avatar name={found.nickname} imageUrl={found.avatarUrl} />
            <AppText variant="title2" color={colors.textStrong}>
              {t('friendAdd.scanResultName', { name: found.nickname })}
            </AppText>
          </View>
          <AppText variant="body2Bold" style={styles.resultText}>
            {found.areaName
              ? t('friendAdd.scanResultArea', { area: found.areaName })
              : found.lastActiveAt
                ? t('friendAdd.scanResultRecent', { time: formatRelativeTime(found.lastActiveAt) })
                : ''}
          </AppText>
          <View style={styles.sheetButtons}>
            <Button
              label={t('friendAdd.request')}
              variant="dark"
              size="lg"
              disabled={send.isPending}
              onPress={() =>
                send.mutate({ userId: found.id, qrToken: qrToken ?? undefined }, {
                  onSuccess: (result) => {
                    if (result.status === 'pending') {
                      setSentTo(found.nickname);
                      return;
                    }
                    showToast(t('friendAdd.becameFriends', { name: found.nickname }));
                    router.dismissTo('/people');
                  },
                })
              }
            />
            {/* 피그마는 '취소'. 누르면 다시 찍을 수 있게 돌아갑니다 */}
            <Button label={t('common.cancel')} variant="neutral" size="lg" onPress={rescan} />
          </View>
        </View>
      ) : null}

      <RequestSentPopup
        nickname={sentTo}
        onClose={() => {
          setSentTo(null);
          router.back();
        }}
      />
    </View>
  );
}

/** 어두운 카메라 화면용 상단 바 (공통 Header 는 밝은 배경용) */
function HeaderOnDark({ title }: { title: string }) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View style={styles.header}>
      <Pressable accessibilityRole="button" onPress={() => router.back()} style={styles.back} hitSlop={4}>
        <Ionicons name="chevron-back" size={24} color={colors.white} />
      </Pressable>
      <AppText variant="body1Bold" color={colors.white} style={styles.headerTitle} align="center">
        {title}
      </AppText>
      <View style={styles.back} />
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  container: { flex: 1, backgroundColor: '#1E1E1E' },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.35)' },
  overlay: { flex: 1 },
  header: { height: layout.headerHeight, flexDirection: 'row', alignItems: 'center' },
  back: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 24 },
  frame: {
    width: FRAME_SIZE,
    height: FRAME_SIZE,
    borderRadius: 16,
    borderWidth: 2,
    borderColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  permission: { alignItems: 'center', gap: 12, padding: 20, borderRadius: radius.sm, backgroundColor: colors.background },
  torch: {
    width: 52,
    height: 52,
    borderRadius: 26,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  torchOn: { backgroundColor: colors.white },
  bottom: { paddingHorizontal: 16, paddingBottom: 16 },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
    paddingBottom: 32,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    backgroundColor: colors.background,
  },
  grabber: { alignSelf: 'center', width: 58, height: 4, borderRadius: 2, backgroundColor: '#B9B9B9', marginTop: 12, marginBottom: 16 },
  foundDesc: { paddingHorizontal: 12, paddingTop: 12, paddingBottom: 24 },
  resultRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 4 },
  resultText: { paddingHorizontal: 56, paddingTop: 4, paddingBottom: 24 },
  sheetButtons: { gap: 12 },
}));
