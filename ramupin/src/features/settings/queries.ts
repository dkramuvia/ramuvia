import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useEffect } from 'react';

import {
  geofencesApi,
  hideModeApi,
  historyApi,
  notificationSettingsApi,
  profileApi,
  safetyApi,
  scheduledMessagesApi,
} from '@/api/endpoints/settings';
import i18n from '@/i18n';
import { useAuthStore } from '@/stores/authStore';
import { showToast } from '@/utils/toast';
import { saveGeofenceSnapshot } from '@/features/location/geofenceSnapshot';
import { saveSosContactsSnapshot } from '@/features/sos/sosContactsSnapshot';
import type { Geofence, HideModeSetting, HistoryCategory, NotificationSettings, SafetySetting, ScheduledMessage, User } from '@/types/models';

const keys = {
  accountInfo: ['me', 'account-info'] as const,
  hideMode: ['settings', 'hide-mode'] as const,
  safety: ['settings', 'safety'] as const,
  notifications: ['settings', 'notifications'] as const,
  geofences: ['geofences'] as const,
  scheduled: ['scheduled-messages'] as const,
  history: (category?: HistoryCategory) => ['history', category ?? 'all'] as const,
  journey: (userId: string) => ['journey', userId] as const,
};

export const useAccountInfo = () => useQuery({ queryKey: keys.accountInfo, queryFn: profileApi.accountInfo });
export const useHideMode = () => useQuery({ queryKey: keys.hideMode, queryFn: hideModeApi.get });
export function useSaveHideMode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (setting: HideModeSetting) => hideModeApi.save(setting),
    // 진행 중이던 조회가 예전 값으로 덮으면 지도 배너와 설정 스위치가 어긋납니다 (12-04 A32 리포트 E-01)
    onMutate: async (setting) => {
      await queryClient.cancelQueries({ queryKey: keys.hideMode });
      const previous = queryClient.getQueryData<HideModeSetting>(keys.hideMode);
      queryClient.setQueryData(keys.hideMode, setting);
      return { previous };
    },
    onError: (error, _setting, context) => {
      if (context?.previous) queryClient.setQueryData(keys.hideMode, context.previous);
      showToast(serverMessage(error) ?? i18n.t('common.requestFailed'));
    },
  });
}

export const useNotificationSettings = () => useQuery({ queryKey: keys.notifications, queryFn: notificationSettingsApi.get });
export function useSaveNotificationSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: NotificationSettings) => notificationSettingsApi.save(settings),
    // 화면에서 토글을 누르면 바로 반영돼야 합니다 (서버 응답을 기다리지 않음)
    onMutate: (settings) => queryClient.setQueryData(keys.notifications, settings),
    onSuccess: (saved) => queryClient.setQueryData(keys.notifications, saved),
  });
}

export const useSafetySetting = () =>
  useQuery({
    queryKey: keys.safety,
    queryFn: async () => {
      const setting = await safetyApi.get();
      // 인터넷이 끊긴 SOS 때 문자 창에 쓸 연락처 사본 (C1)
      void saveSosContactsSnapshot(setting.contacts, setting.smsEnabled);
      return setting;
    },
  });
export function useSaveSafetySetting() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (setting: SafetySetting) => safetyApi.save(setting),
    onSuccess: (_d, setting) => {
      queryClient.setQueryData(keys.safety, setting);
      // 새 연락처의 가린 번호·id 와 기기 사본을 서버 기준으로 다시 받습니다
      void queryClient.invalidateQueries({ queryKey: keys.safety });
    },
    // 국내 휴대폰 번호가 아니면 서버가 이유를 문장으로 보냅니다
    onError: (error) => showToast(serverMessage(error) ?? i18n.t('common.requestFailed')),
  });
}

export function useGeofences() {
  const query = useQuery({ queryKey: keys.geofences, queryFn: geofencesApi.list });
  // 백그라운드 수집은 react-query 캐시를 볼 수 없어, 근처 판단에 필요한 것만 기기에 저장해 둡니다.
  // 안심장소 근처에서는 5초 주기로 올려, 경계를 넘은 시각이 정확해집니다 (GPS 보고서 2-1 2번)
  useEffect(() => {
    if (query.data) void saveGeofenceSnapshot(query.data);
  }, [query.data]);
  return query;
}
export function useSaveGeofence() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (geofence: Omit<Geofence, 'id'> & { id?: string }) => geofencesApi.save(geofence),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.geofences }),
    // 등급 한도(장소 수·알림 켠 장소 수)에 걸리면 서버가 이유를 문장으로 보냅니다
    onError: (error) => showToast(serverMessage(error) ?? i18n.t('common.requestFailed')),
  });
}
/**
 * 장소 삭제. 12-15 대표 피그마 '안전지역 삭제가 안됨': 실패해도 아무 안내가 없어 지워지지 않은 채 창만 남았습니다.
 * 누르는 즉시 목록에서 빼고, 실패하면 이유를 알려 주며 목록을 되돌립니다.
 * 이미 지워진 장소(다른 기기에서 지움 → 404)는 지워진 것으로 봅니다
 */
export function useRemoveGeofence() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      try {
        await geofencesApi.remove(id);
      } catch (error) {
        if (isAxiosError(error) && error.response?.status === 404) return;
        throw error;
      }
    },
    onMutate: async (id: string) => {
      await queryClient.cancelQueries({ queryKey: keys.geofences });
      const before = queryClient.getQueryData<Geofence[]>(keys.geofences);
      if (before) queryClient.setQueryData<Geofence[]>(keys.geofences, before.filter((g) => g.id !== id));
      return { before };
    },
    onError: (error, _id, context) => {
      if (context?.before) queryClient.setQueryData(keys.geofences, context.before);
      showToast(serverMessage(error) ?? i18n.t('common.requestFailed'));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.geofences }),
  });
}

/** 예약 메시지 저장을 서버가 거절한 이유(code) → 안내 문구 키 */
const SCHEDULED_ERROR_KEYS: Record<string, string> = {
  SCHEDULED_AT_PAST: 'scheduled.pastTime',
  SCHEDULED_MESSAGE_NOT_FOUND: 'scheduled.notEditable',
  NOT_FRIEND: 'scheduled.notFriend',
};

export const useScheduledMessages = () => useQuery({ queryKey: keys.scheduled, queryFn: scheduledMessagesApi.list });
export function useSaveScheduledMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (message: Omit<ScheduledMessage, 'id'> & { id?: string }) => scheduledMessagesApi.save(message),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.scheduled }),
    // 서버가 거절하면 이유를 보여 줍니다. 예전에는 아무 반응 없이 편집 창만 남았습니다 (12-04 A32 리포트 E-05)
    onError: (error) => {
      const code = serverCode(error);
      const key = code ? SCHEDULED_ERROR_KEYS[code] : undefined;
      showToast(key ? i18n.t(key) : (serverMessage(error) ?? i18n.t('common.requestFailed')));
      // 목록이 바뀌었을 수 있습니다 (이미 보냈거나 지워짐)
      void queryClient.invalidateQueries({ queryKey: keys.scheduled });
    },
  });
}
/**
 * 예약 메시지 지우기.
 *
 * 대표 리포트(12-07): 확인 창에서 삭제를 눌러도 남아 있을 때가 있었습니다.
 * 예전에는 목록을 다시 받아 올 때까지 창이 열려 있어 한 번 더 누르기 쉬웠고, 두 번째 요청은 이미 지워져 404 가
 * 났습니다. 이때 react-query 는 마지막 mutate 의 콜백만 부르므로 창을 닫는 콜백이 불리지 않았고, 실패도 조용히
 * 넘어가 아무 반응이 없어 보였습니다. 이제 목록에서 바로 빼고(실패하면 되돌림), 이미 없으면(404) 지워진 것으로 봅니다
 */
export function useRemoveScheduledMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      try {
        await scheduledMessagesApi.remove(id);
      } catch (error) {
        if (serverCode(error) === 'SCHEDULED_MESSAGE_NOT_FOUND') return;
        throw error;
      }
    },
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: keys.scheduled });
      const previous = queryClient.getQueryData<ScheduledMessage[]>(keys.scheduled);
      if (previous) queryClient.setQueryData<ScheduledMessage[]>(keys.scheduled, previous.filter((m) => m.id !== id));
      return { previous };
    },
    onError: (error, _id, context) => {
      if (context?.previous) queryClient.setQueryData(keys.scheduled, context.previous);
      showToast(serverMessage(error) ?? i18n.t('common.requestFailed'));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.scheduled }),
  });
}

export const useHistory = (category?: HistoryCategory) =>
  useQuery({ queryKey: keys.history(category), queryFn: () => historyApi.events(category) });

/** 내 최근 며칠 이동 합계 (서버 통계) */
export const useJourneyStats = (days: 7 | 30) =>
  useQuery({ queryKey: ['journey-stats', days], queryFn: () => historyApi.journeyStats(days) });

export const useJourney = (userId: string) =>
  useQuery({ queryKey: keys.journey(userId), queryFn: () => historyApi.journey(userId), enabled: !!userId });

export function useUpdateProfile() {
  const updateUser = useAuthStore((s) => s.updateUser);
  return useMutation({
    mutationFn: (patch: Pick<Partial<User>, 'nickname' | 'avatarUrl' | 'gender' | 'statusMessage'>) => profileApi.update(patch),
    onSuccess: (user) => updateUser(user),
  });
}

/** 서버가 보낸 거절 이유 (문장). 없으면 null */
function serverMessage(error: unknown): string | null {
  const message = isAxiosError<{ message?: unknown }>(error) ? error.response?.data?.message : undefined;
  return typeof message === 'string' ? message : null;
}

/** 서버가 보낸 거절 코드. 없으면 null */
function serverCode(error: unknown): string | null {
  const code = isAxiosError<{ code?: unknown }>(error) ? error.response?.data?.code : undefined;
  return typeof code === 'string' ? code : null;
}
