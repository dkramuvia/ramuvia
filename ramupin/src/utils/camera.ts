import * as ImagePicker from 'expo-image-picker';
import { Linking } from 'react-native';

import i18n from '@/i18n';
import { showToast } from '@/utils/toast';

/** 이보다 빨리 '취소' 로 돌아오면 카메라 화면이 아예 뜨지 않은 것으로 봅니다 */
const NEVER_SHOWN_MS = 700;

/**
 * 카메라로 사진 한 장 찍기 (채팅 첨부 · 갤러리 새 사진 공용).
 *
 * A32 에서 카메라를 눌러도 아무것도 안 뜨고 안내도 없었습니다 (12-04 A32 리포트 E-04).
 * 실패가 `void` 로 묻혀 원인을 알 수 없었으므로, 권한을 먼저 묻고 · 못 열면 이유를 토스트로 보여 줍니다.
 * 찍은 사진이 없으면 null.
 */
export async function takePhotoWithCamera(): Promise<ImagePicker.ImagePickerAsset[] | null> {
  try {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      showToast(i18n.t('gallery.cameraDenied'));
      // 다시 묻지 않음으로 막혀 있으면 설정 화면으로
      if (!permission.canAskAgain) void Linking.openSettings();
      return null;
    }
    const startedAt = Date.now();
    const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8 });
    if (result.canceled) {
      // 이전 선택기가 열린 채로 남아 있으면 모듈이 곧바로 '취소' 를 돌려줍니다. 사용자가 취소한 것과 구분해 알려 줍니다
      if (Date.now() - startedAt < NEVER_SHOWN_MS) showToast(i18n.t('chat.cameraFailed', { reason: 'canceled' }));
      return null;
    }
    return result.assets.length ? result.assets : null;
  } catch (e) {
    const reason = e instanceof Error ? ((e as { code?: string }).code ?? e.message) : String(e);
    showToast(i18n.t('chat.cameraFailed', { reason }));
    return null;
  }
}
