import { isAxiosError } from 'axios';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, View } from 'react-native';

import { profileApi } from '@/api/endpoints/settings';
import { AppText, Button, Screen, SegmentButtons, TextField } from '@/components/ui';
import { CharacterPicker } from '@/features/settings/CharacterPicker';
import { providerLabel } from '@/features/auth/providerLabel';
import { ProfileCard } from '@/features/settings/ProfileCard';
import { useAccountInfo, useUpdateProfile } from '@/features/settings/queries';
import { useAuthStore } from '@/stores/authStore';
import { makeStyles, radius, useColors } from '@/theme';
import type { Gender } from '@/types/models';
import { formatDate } from '@/utils/time';
import { showToast } from '@/utils/toast';

// TODO(정책): 사용자명 규칙은 서버 정책과 맞추기 (WBS 3.9, 피그마: 2~8글자, 한글·영문·숫자)
const NICKNAME_RULE = /^[가-힣a-zA-Z0-9]{2,8}$/;
/** 서버 AVATAR_MAX_BYTES 와 같습니다 */
const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

/** 캐릭터는 `avatar:boy-01`, 올린 사진은 https 주소입니다 */
const isPhoto = (avatar?: string | null) => !!avatar && !avatar.startsWith('avatar:');

/** 서버가 알려 준 이유 (예: '이 사진은 쓸 수 없어요'). 없으면 null */
function serverMessage(error: unknown): string | null {
  const message = isAxiosError<{ message?: unknown }>(error) ? error.response?.data?.message : undefined;
  return typeof message === 'string' ? message : null;
}

/**
 * 피그마: 프로필 편집 (283:25613)
 * 기획: 성별 선택 → 캐릭터 좌우 선택 또는 갤러리 사진, 사용자명은 중복 확인 후 저장
 */
export default function ProfileEditScreen() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const me = useAuthStore((s) => s.user);
  const update = useUpdateProfile();
  const { data: account } = useAccountInfo();

  const [gender, setGender] = useState<Gender>(me?.gender ?? 'male');
  const [avatarKey, setAvatarKey] = useState<string | undefined>(me?.avatarUrl);
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  // 대표 리포트 2차 100: 사진을 한 번 고르면 캐릭터 고르는 칸이 사라져 다시 캐릭터로 바꿀 수 없었습니다.
  // 사진을 쓰는 중이면 그 사진을 보여 주고, [캐릭터 고르기] 로 언제든 돌아갈 수 있게 했습니다.
  // (예전에는 사진인 사람도 캐릭터 칸이 열리며 첫 캐릭터로 바뀌어, 이름만 고쳐도 사진이 사라졌습니다)
  const [mode, setMode] = useState<'photo' | 'character'>(isPhoto(me?.avatarUrl) ? 'photo' : 'character');
  const [uploading, setUploading] = useState(false);
  const [nickname, setNickname] = useState(me?.nickname ?? '');
  const [checkState, setCheckState] = useState<'unchecked' | 'available' | 'taken'>('available');

  const nicknameChanged = nickname !== me?.nickname;
  // 가입 때 받은 이름(소셜 로그인 등)이 규칙에 안 맞으면 사진만 바꾸려 해도 저장 버튼이 꺼져 있었습니다 (대표 리포트 15).
  // 규칙은 이름을 바꿀 때만 봅니다
  const nicknameValid = !nicknameChanged || NICKNAME_RULE.test(nickname);

  const checkNickname = async () => {
    // 대표 리포트 4차: 지금 이름 그대로면 버튼이 꺼져 있어 눌러도 반응이 없었습니다 → 안내
    if (!nicknameChanged) {
      showToast(t('profileEdit.currentName'));
      return;
    }
    if (checkState === 'available') {
      showToast(t('profileEdit.available'));
      return;
    }
    const available = await profileApi.isNicknameAvailable(nickname);
    setCheckState(available ? 'available' : 'taken');
  };

  const pickPhoto = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.8,
      // 서버는 jpg·png 만 받습니다. 아이폰 HEIC 는 jpg 로 바꿔서 받습니다 (안드로이드는 자르기 결과가 jpg)
      preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    });
    if (result.canceled) return;
    const asset = result.assets[0];
    if (asset.mimeType && !['image/jpeg', 'image/png'].includes(asset.mimeType)) {
      showToast(t('profileEdit.unsupportedType'));
      return;
    }
    if (asset.fileSize != null && asset.fileSize > AVATAR_MAX_BYTES) {
      showToast(t('profileEdit.tooLarge'));
      return;
    }
    setPhotoUri(asset.uri);
    setMode('photo');
  };

  const save = async () => {
    // 갤러리에서 고른 사진은 먼저 서버에 올리고, 받은 주소를 저장합니다.
    // 폰 안 주소(file://)를 그대로 저장하면 친구 화면에서는 사진이 안 보였습니다 (10-12)
    let avatarUrl = avatarKey;
    if (photoUri) {
      setUploading(true);
      try {
        avatarUrl = await profileApi.uploadAvatar(photoUri);
      } catch (error) {
        showToast(serverMessage(error) ?? t('profileEdit.uploadFailed'));
        return;
      } finally {
        setUploading(false);
      }
    }
    update.mutate(
      // 이름을 안 바꿨으면 보내지 않습니다 (규칙에 안 맞는 예전 이름 때문에 서버가 거절하지 않게)
      { gender, avatarUrl, ...(nicknameChanged ? { nickname } : {}) },
      {
        // 저장된 프로필은 useUpdateProfile 이 로그인 정보(내 사진)에 바로 넣습니다
        onSuccess: () => {
          setPhotoUri(null);
          showToast(t('profileEdit.saved'));
          router.back();
        },
        // 예전에는 실패해도 아무 말이 없어 '사진이 안 바뀐다' 로 보였습니다 (대표 리포트 15)
        onError: (error) => showToast(serverMessage(error) ?? t('common.requestFailed')),
      },
    );
  };

  const helper = !nicknameValid
    ? undefined
    : checkState === 'available' && nicknameChanged
      ? t('profileEdit.available')
      : undefined;

  return (
    <Screen title={t('screens.profileEdit')} tab="map" contentStyle={styles.content}>
      <ProfileCard />

      <View style={styles.section}>
        <AppText variant="label1" color={colors.textSecondary}>
          {t('profileEdit.avatar')}
        </AppText>
        <SegmentButtons
          value={gender}
          onChange={(g) => {
            setGender(g);
            setPhotoUri(null);
            setMode('character');
          }}
          options={[
            { value: 'male', label: t('profileEdit.male') },
            { value: 'female', label: t('profileEdit.female') },
          ]}
        />
      </View>

      {mode === 'photo' && (photoUri ?? avatarKey) ? (
        <View style={styles.photoWrap}>
          <Pressable onPress={pickPhoto}>
            <Image source={{ uri: photoUri ?? avatarKey }} style={styles.photo} />
          </Pressable>
          <Button
            label={t('profileEdit.useCharacter')}
            variant="neutral"
            size="sm"
            onPress={() => {
              setPhotoUri(null);
              setMode('character');
            }}
          />
        </View>
      ) : (
        <CharacterPicker gender={gender} value={avatarKey} onChange={setAvatarKey} />
      )}

      <Button label={t('profileEdit.fromGallery')} variant="neutral" size="lg" onPress={pickPhoto} style={styles.galleryButton} />

      <TextField
        label={t('profileEdit.username')}
        value={nickname}
        onChangeText={(v) => {
          setNickname(v);
          setCheckState(v === me?.nickname ? 'available' : 'unchecked');
        }}
        maxLength={8}
        showCount
        helperText={helper ?? t('profileEdit.usernameHelp')}
        errorText={
          nickname && !nicknameValid ? t('profileEdit.usernameInvalid') : checkState === 'taken' ? t('profileEdit.taken') : undefined
        }
        right={
          <Button
            label={t('profileEdit.checkDuplicate')}
            variant={nicknameChanged && nicknameValid && checkState === 'unchecked' ? 'soft' : 'neutral'}
            size="xs"
            shape="square"
            disabled={!nicknameValid}
            onPress={checkNickname}
          />
        }
      />

      {account ? (
        <View style={styles.account}>
          <AppText variant="label1Bold">{t('profileEdit.accountTitle')}</AppText>
          {[
            [t('profileEdit.accountId'), account.publicId],
            [t('profileEdit.joinedAt'), formatDate(account.joinedAt, 'full')],
            [t('profileEdit.phone'), account.phoneMasked ?? '-'],
            [t('profileEdit.birthDate'), account.birthDate ? formatDate(account.birthDate, 'full') : '-'],
            [t('profileEdit.loginWith'), account.providers.map(providerLabel).join(', ') || '-'],
          ].map(([label, value]) => (
            <View key={label} style={styles.accountRow}>
              <AppText variant="body2" color={colors.textTertiary} style={styles.accountLabel}>
                {label}
              </AppText>
              <AppText variant="body2" style={styles.flex}>
                {value}
              </AppText>
            </View>
          ))}
        </View>
      ) : null}

      <Button
        label={t('profileEdit.save')}
        size="lg"
        disabled={!nicknameValid || checkState !== 'available' || update.isPending || uploading}
        onPress={() => void save()}
      />
    </Screen>
  );
}

const useStyles = makeStyles((colors) => ({
  content: { gap: 16 },
  section: { gap: 8 },
  photoWrap: { alignSelf: 'center', alignItems: 'center', gap: 12 },
  // 캐릭터 카드와 같은 크기 (CharacterPicker)
  photo: { width: 164, height: 186, borderRadius: 16 },
  galleryButton: { marginTop: 8 },
  // 대표 리포트 2차 108: 가입 정보 (피그마 v2.5 프로필 편집 초록 칸)
  account: { gap: 8, padding: 16, borderRadius: radius.md, backgroundColor: colors.surfaceGlass },
  accountRow: { flexDirection: 'row', gap: 12 },
  accountLabel: { width: 84 },
  flex: { flex: 1 },
}));
