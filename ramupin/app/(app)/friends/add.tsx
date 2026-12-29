import { router, type Href } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Modal, Pressable, Share, View, type ImageSourcePropType } from 'react-native';

import { friendsApi } from '@/api';
import { AppText, Button, Screen, TextField } from '@/components/ui';
import { RequestSentPopup } from '@/features/friends/RequestSentPopup';
import { buildFriendQr } from '@/features/friends/qr';
import { useSendFriendRequest } from '@/features/friends/queries';
import { blockedRequestReason } from '@/features/friends/relation';
import { useAuthStore } from '@/stores/authStore';
import { makeStyles, useColors } from '@/theme';
import { showToast } from '@/utils/toast';

type MenuItem = { key: string; icon: ImageSourcePropType; href?: Href; onPress?: () => void };

// 피그마 v3.1 친구추가 (7091:71486): 메뉴 아이콘은 입체 아이콘
const ICON_QR = require('../../../assets/icons/friend-qr.png');
const ICON_PIN = require('../../../assets/icons/friend-pin.png');

/** 위: 친구요청 대기 (받은 · 보낸 요청 목록으로) */
const PENDING: MenuItem[] = [
  { key: 'receivedRequests', icon: ICON_QR, href: { pathname: '/friends/requests', params: { tab: 'received' } } },
  { key: 'sentRequests', icon: ICON_PIN, href: { pathname: '/friends/requests', params: { tab: 'sent' } } },
];

const MENU: MenuItem[] = [
  { key: 'myQr', icon: ICON_QR, href: '/friends/my-qr' },
  { key: 'byContacts', icon: require('../../../assets/icons/friend-contacts.png'), href: '/friends/contacts' },
  { key: 'nearby', icon: ICON_PIN, href: '/friends/nearby' },
  { key: 'byQrScan', icon: require('../../../assets/icons/friend-qr-scan.png'), href: '/friends/qr-scan' },
];

// 12-15 대표 피그마: 전화번호로 추가 · 나의 라무핀 공유 아이콘 (피그마 그림에서 잘라 낸 임시 이미지)
const ICON_PHONE = require('../../../assets/icons/friend-phone.png');
const ICON_SHARE = require('../../../assets/icons/friend-share-v33.png');

/** 피그마: 친구 추가 (v3.1 7091:71486) */
export default function FriendAddScreen() {
  const styles = useStyles();
  const colors = useColors();
  const { t } = useTranslation();
  const me = useAuthStore((s) => s.user);
  const [idModal, setIdModal] = useState(false);
  const [phoneModal, setPhoneModal] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const shareInvite = () => {
    if (!me) return;
    Share.share({ message: t('friendAdd.inviteMessage', { id: me.publicId, link: buildFriendQr(me.publicId) }) });
  };

  return (
    <Screen title={t('friendAdd.title')} tab="people" contentStyle={styles.content}>
      <View style={styles.section}>
        <AppText variant="body1Bold" color={colors.textStrong}>
          {t('friendAdd.pending')}
        </AppText>
        <MenuList items={PENDING} />
      </View>

      <View style={styles.section}>
        <AppText variant="body1Bold" color={colors.textStrong}>
          {t('friendAdd.title')}
        </AppText>
        {/*
          12-15 대표 피그마: 사용자 ID · 전화번호 · 내 QR · 주소록 · 근처 · QR 스캔 · 나의 라무핀 공유를 한 목록으로.
          전화번호는 주소록에 없는 친구를 번호만으로 추가하려는 것입니다.
          Mail 은 공유창과 같은 내용이라 대표가 뺐습니다 (공유창에서 메일도 고를 수 있습니다)
        */}
        <MenuList
          items={[
            { key: 'byUserId', icon: ICON_QR, onPress: () => setIdModal(true) },
            { key: 'byPhone', icon: ICON_PHONE, onPress: () => setPhoneModal(true) },
            ...MENU,
            { key: 'shareMyRamupin', icon: ICON_SHARE, onPress: shareInvite },
          ]}
        />
      </View>

      {/* v3.1: '알 만한 사람' 제목을 빼고 연락처 동기화를 바로 둡니다 */}
      <View style={styles.syncBox}>
        <AppText variant="body1Bold" color={colors.textStrong} style={styles.syncTitle}>
          {t('friendAdd.contactSync')}
        </AppText>
        <AppText variant="label2" color={colors.textSecondary} align="center">
          {t('friendAdd.contactSyncDesc')}
        </AppText>
        <Button label={t('friendAdd.sync')} variant="brownLight" size="xs" shape="square" onPress={() => router.push('/friends/contacts')} />
      </View>

      <UserIdModal
        visible={idModal}
        onClose={() => setIdModal(false)}
        onSent={(nickname) => {
          setIdModal(false);
          setSentTo(nickname);
        }}
      />
      <PhoneModal
        visible={phoneModal}
        onClose={() => setPhoneModal(false)}
        onSent={(nickname) => {
          setPhoneModal(false);
          setSentTo(nickname);
        }}
      />
      <RequestSentPopup nickname={sentTo} onClose={() => setSentTo(null)} />
    </Screen>
  );
}

function MenuList({ items }: { items: MenuItem[] }) {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.menu}>
      {items.map((item) => (
        <Pressable
          key={item.key}
          accessibilityRole="button"
          onPress={() => (item.onPress ? item.onPress() : item.href && router.push(item.href))}
          style={styles.menuItem}
        >
          <Image source={item.icon} style={styles.menuIcon} />
          <AppText variant="body1">{t(`friendAdd.${item.key}`)}</AppText>
        </Pressable>
      ))}
    </View>
  );
}

// 피그마에 ID 입력 화면이 없어 간단한 입력 팝업으로 구성
function UserIdModal({ visible, onClose, onSent }: { visible: boolean; onClose: () => void; onSent: (nickname: string) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [userId, setUserId] = useState('');
  const [error, setError] = useState<string>();
  const [searching, setSearching] = useState(false);
  const send = useSendFriendRequest();

  const submit = async () => {
    setSearching(true);
    setError(undefined);
    const user = await friendsApi.findUser(userId.trim()).catch(() => null);
    setSearching(false);
    if (!user) {
      setError(t('friendAdd.userNotFound'));
      return;
    }
    const blocked = blockedRequestReason(user);
    if (blocked) {
      setError(t(blocked));
      return;
    }
    send.mutate({ userId: user.id }, {
      onSuccess: (result) => {
        setUserId('');
        if (result.status === 'accepted') {
          showToast(t('friendAdd.becameFriends', { name: user.nickname }));
          onClose();
        } else {
          onSent(user.nickname);
        }
      },
    });
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.modalCard} onPress={() => undefined}>
          <AppText variant="title4">{t('friendAdd.enterUserId')}</AppText>
          <TextField
            label={t('friendAdd.userId')}
            value={userId}
            onChangeText={(v) => {
              setUserId(v);
              setError(undefined);
            }}
            errorText={error}
            keyboardType="number-pad"
            autoFocus
          />
          <View style={styles.modalButtons}>
            <Button label={t('common.cancel')} variant="neutral" onPress={onClose} style={styles.flex} />
            <Button
              label={t('friendAdd.request')}
              variant="dark"
              disabled={!userId.trim() || searching || send.isPending}
              onPress={submit}
              style={styles.flex}
            />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/**
 * 전화번호로 친구 추가 (12-15 대표 피그마).
 *
 * 서버의 주소록 찾기(`/friends/contacts/match`)에 번호 하나만 보냅니다 — 번호는 서버가 해시로 바꿔
 * 조회에만 쓰고 버리고, 상대가 '내 번호를 아는 사람이 나를 찾게 하기' 를 꺼 두었으면 찾지 않습니다.
 * 이미 친구인 사람과 나 자신도 서버가 빼므로, 못 찾았을 때는 그 이유들을 함께 알려 줍니다
 */
function PhoneModal({ visible, onClose, onSent }: { visible: boolean; onClose: () => void; onSent: (nickname: string) => void }) {
  const styles = useStyles();
  const { t } = useTranslation();
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string>();
  const [searching, setSearching] = useState(false);
  const send = useSendFriendRequest();
  const digits = phone.replace(/\D/g, '');

  const submit = async () => {
    setSearching(true);
    setError(undefined);
    const found = await friendsApi.matchContacts([digits]).catch(() => null);
    setSearching(false);
    const match = found?.[0];
    if (!match) {
      setError(t('friendAdd.phoneNotFound'));
      return;
    }
    if (match.requested) {
      setError(t('friendAdd.alreadyRequested'));
      return;
    }
    send.mutate({ userId: match.user.id }, {
      onSuccess: (result) => {
        setPhone('');
        if (result.status === 'accepted') {
          showToast(t('friendAdd.becameFriends', { name: match.user.nickname }));
          onClose();
        } else {
          onSent(match.user.nickname);
        }
      },
    });
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.modalCard} onPress={() => undefined}>
          <AppText variant="title4">{t('friendAdd.enterPhone')}</AppText>
          <TextField
            label={t('friendAdd.phone')}
            value={phone}
            onChangeText={(v) => {
              setPhone(v);
              setError(undefined);
            }}
            errorText={error}
            keyboardType="phone-pad"
            placeholder="010-0000-0000"
            autoFocus
          />
          <View style={styles.modalButtons}>
            <Button label={t('common.cancel')} variant="neutral" onPress={onClose} style={styles.flex} />
            <Button
              label={t('friendAdd.request')}
              variant="dark"
              // 서버도 9자리 미만 번호는 버립니다 (contacts.service.ts)
              disabled={digits.length < 9 || searching || send.isPending}
              onPress={submit}
              style={styles.flex}
            />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const useStyles = makeStyles((colors) => ({
  content: { gap: 24, paddingTop: 8 },
  flex: { flex: 1 },
  menu: { gap: 10 },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  // 피그마 40~45 크기 입체 아이콘
  menuIcon: { width: 44, height: 44 },
  section: { gap: 12 },
  syncBox: { alignItems: 'center', gap: 8 },
  syncTitle: { alignSelf: 'stretch' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', paddingHorizontal: 20 },
  modalCard: { borderRadius: 10, backgroundColor: colors.popup, padding: 24, gap: 16 },
  modalButtons: { flexDirection: 'row', gap: 8 },
}));
