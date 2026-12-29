import * as FileSystem from 'expo-file-system/legacy';
import { getCalendars } from 'expo-localization';

import { apiClient, mockResponse } from '../client';
import { mockFriends, mockMe } from '../mock/data';
import {
  mockGeofences,
  mockHideMode,
  mockHistory,
  mockJourney,
  mockSafety,
  mockScheduledMessages,
} from '../mock/settings';
import { env, isLive } from '@/config/env';
import { inbox } from '@/db/inbox';
import { describeOnDevice } from '@/features/location/address';
import { rememberHideMode } from '@/features/location/hideScope';
import { isMeId } from '@/stores/authStore';
import { usePreferencesStore } from '@/stores/preferencesStore';
import type {
  Geofence,
  HideModeSetting,
  HistoryCategory,
  HistoryEvent,
  JourneyDay,
  SafetySetting,
  NotificationSettings,
  ScheduledMessage,
  User,
} from '@/types/models';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/**
 * 프로필 사진 형식. 서버 storage.service 의 AVATAR_TYPES (jpg·png) 와 같습니다 — 지도 핀 그림을 만들 수 있는 형식만.
 * webp·heic 를 그대로 올리면 서버가 거절해 사진이 안 바뀌었습니다 (대표 리포트 15). 고를 때 jpg 로 받아 옵니다 (profile-edit)
 */
const AVATAR_TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };

/** 가입 정보 (서버 GET /me/account-info) */
export interface AccountInfo {
  publicId: string;
  birthDate: string | null;
  joinedAt: string;
  /** 010-****-5678. 번호 없이 가입했으면 null */
  phoneMasked: string | null;
  /** kakao · naver · google · apple · x · facebook */
  providers: string[];
}

export const profileApi = {
  /** 가입 정보 (대표 리포트 2차 108) */
  async accountInfo(): Promise<AccountInfo> {
    if (!isLive('me')) {
      return mockResponse({ publicId: mockMe.publicId, birthDate: mockMe.birthDate ?? null, joinedAt: '2026-09-18T01:00:00.000Z', phoneMasked: '010-****-5678', providers: ['kakao'] });
    }
    const { data } = await apiClient.get<AccountInfo>('/me/account-info');
    return data;
  },

  /** 닉네임 중복 확인 (WBS 3.9) */
  async isNicknameAvailable(nickname: string): Promise<boolean> {
    if (!isLive('me')) {
      const taken = mockFriends.some((f) => f.nickname === nickname);
      return mockResponse(!taken);
    }
    const { data } = await apiClient.get<{ available: boolean }>('/users/nickname-availability', { params: { nickname } });
    return data.available;
  },

  async update(patch: Pick<Partial<User>, 'nickname' | 'avatarUrl' | 'gender' | 'statusMessage'>): Promise<User> {
    if (!isLive('me')) {
      Object.assign(mockMe, patch);
      return mockResponse(clone(mockMe));
    }
    const { data } = await apiClient.patch<User>('/me', patch);
    return data;
  },

  /**
   * 프로필 사진 올리기 (WBS 3.9). 올린 사진의 주소를 돌려줍니다 — 이 주소를 update 로 저장합니다.
   *
   * 예전에는 폰 안 주소(file://)를 그대로 저장해서 내 폰에서만 보이고 친구 화면에는 안 보였습니다.
   * 갤러리 올리기와 같게, 서버가 준 주소로 저장소에 직접 올립니다 (파일이 API 서버를 거치지 않습니다)
   */
  async uploadAvatar(uri: string): Promise<string> {
    if (!isLive('me')) return mockResponse(uri, 600);
    const info = await FileSystem.getInfoAsync(uri);
    if (!info.exists) throw new Error('사진을 찾을 수 없습니다');
    const extension = uri.split('?')[0].split('.').pop()?.toLowerCase() ?? '';
    const contentType = AVATAR_TYPES[extension] ?? 'image/jpeg';
    const { data: target } = await apiClient.post<{ uploadUrl: string; avatarUrl: string }>('/me/avatar/upload-target', {
      contentType,
      bytes: info.size,
    });
    const result = await FileSystem.uploadAsync(target.uploadUrl, uri, {
      httpMethod: 'PUT',
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers: { 'Content-Type': contentType },
    });
    if (result.status < 200 || result.status >= 300) throw new Error(`사진 올리기 실패 (${result.status})`);
    return target.avatarUrl;
  },

  /** 회원 탈퇴 (WBS 11.2: 전체 삭제, 복구 불가) */
  async withdraw(reason: string): Promise<void> {
    if (!isLive('me')) return mockResponse(undefined, 600);
    await apiClient.delete('/me', { data: { reason } });
  },
};

export const hideModeApi = {
  async get(): Promise<HideModeSetting> {
    if (!isLive('me')) return mockResponse(clone(mockHideMode));
    const { data } = await apiClient.get<HideModeSetting>('/me/hide-mode');
    rememberHideMode(data);
    return data;
  },
  async save(setting: HideModeSetting): Promise<void> {
    if (!isLive('me')) {
      Object.assign(mockHideMode, setting);
      return mockResponse(undefined);
    }
    await apiClient.put('/me/hide-mode', setting);
    rememberHideMode(setting);
  },
};

export const safetyApi = {
  async get(): Promise<SafetySetting> {
    if (!isLive('sos')) return mockResponse(clone(mockSafety));
    const { data } = await apiClient.get<SafetySetting>('/me/safety');
    return data;
  },
  async save(setting: SafetySetting): Promise<void> {
    if (!isLive('sos')) {
      Object.assign(mockSafety, clone(setting));
      return mockResponse(undefined);
    }
    await apiClient.put('/me/safety', {
      sosEnabled: setting.sosEnabled,
      recipientFriendIds: setting.recipientFriendIds,
      recipientGroupIds: setting.recipientGroupIds,
      contacts: setting.contacts.map((c) => ({ name: c.name, phone: c.phone })),
      emergencyName: setting.emergencyName,
      emergencyNumber: setting.emergencyNumber,
      smsEnabled: setting.smsEnabled,
      recordEnabled: setting.recordEnabled,
      longPressStart: setting.longPressStart,
      fixedAlertHours: setting.fixedAlertHours,
      lowBatteryPercent: setting.lowBatteryPercent,
    });
  },
};

export const geofencesApi = {
  async list(): Promise<Geofence[]> {
    if (!isLive('geofence')) return mockResponse(clone(mockGeofences));
    const { data } = await apiClient.get<Geofence[]>('/geofences');
    return data;
  },
  async save(geofence: Omit<Geofence, 'id'> & { id?: string }): Promise<Geofence> {
    if (!isLive('geofence')) {
      if (geofence.id) {
        const index = mockGeofences.findIndex((g) => g.id === geofence.id);
        mockGeofences[index] = geofence as Geofence;
        return mockResponse(clone(geofence as Geofence));
      }
      const created = { ...geofence, id: `g${Date.now()}` };
      mockGeofences.push(created);
      return mockResponse(clone(created));
    }
    const { data } = geofence.id
      ? await apiClient.put<Geofence>(`/geofences/${geofence.id}`, geofence)
      : await apiClient.post<Geofence>('/geofences', geofence);
    return data;
  },
  async remove(id: string): Promise<void> {
    if (!isLive('geofence')) {
      const index = mockGeofences.findIndex((g) => g.id === id);
      if (index >= 0) mockGeofences.splice(index, 1);
      return mockResponse(undefined);
    }
    await apiClient.delete(`/geofences/${id}`);
  },
};

/** 기본값. 서버 마이그레이션의 기본값과 같아야 합니다 */
const DEFAULT_NOTIFICATIONS: NotificationSettings = {
  dndEnabled: false,
  dndStart: '23:00',
  dndEnd: '05:00',
  timezone: 'Asia/Seoul',
  sos: true,
  battery: true,
  geofence: true,
  locationRequest: true,
  friendRequest: true,
  groupActivity: true,
  notice: true,
  marketing: false,
  speeding: true,
};

let mockNotifications: NotificationSettings = { ...DEFAULT_NOTIFICATIONS };

/**
 * 이 기기의 시간대 (`Asia/Seoul`).
 *
 * 방해 금지 "23시" 는 **사용자가 있는 곳의 23시**입니다. 기기가 알려 주는 값을 저장해 두고,
 * 서버가 알림을 보낼 때 그 시간대로 따집니다. 해외에 나가면 기기 시간대가 바뀌므로,
 * 저장할 때마다 지금 값으로 덮어씁니다.
 */
function deviceTimezone(): string {
  return getCalendars()[0]?.timeZone || 'Asia/Seoul';
}

/**
 * 예약 메시지 기준 시간 (설정 > 언어·지역, 보완 4.14).
 * 받는 사람 기준이면 고른 날짜·시각(이 폰 시계 기준 숫자)을 함께 보내고, 서버가 받는 사람 시간대로 실제 시각을 구합니다
 */
function withBasis<T extends { scheduledAt: string }>(message: T) {
  const basis = usePreferencesStore.getState().scheduleTimezone;
  const at = new Date(message.scheduledAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  const localTime = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
  return { ...message, timezoneBasis: basis, localTime };
}

/**
 * 앱을 켤 때 기기 시간대가 서버에 저장된 값과 다르면 맞춥니다.
 * 받는 사람 시각 기준 예약 메시지와 방해 금지 시간이 그 값을 씁니다 — 알림 설정을 저장할 때만 올리면
 * 해외에 나가도 예전 시간대로 남았습니다
 */
export async function syncDeviceTimezone() {
  if (!isLive('me')) return;
  const current = await notificationSettingsApi.get();
  if (current.timezone === deviceTimezone()) return;
  await notificationSettingsApi.save(current);
}

export const notificationSettingsApi = {
  async get(): Promise<NotificationSettings> {
    if (!isLive('me')) return mockResponse(clone(mockNotifications));
    const { data } = await apiClient.get<NotificationSettings>('/me/notification-settings');
    return data;
  },
  async save(settings: NotificationSettings): Promise<NotificationSettings> {
    // 시간대는 화면에서 고르는 값이 아니라 기기에서 읽는 값이라 여기서 채웁니다
    const withTimezone = { ...settings, timezone: deviceTimezone() };
    if (!isLive('me')) {
      mockNotifications = withTimezone;
      return mockResponse(clone(mockNotifications));
    }
    const { data } = await apiClient.put<NotificationSettings>('/me/notification-settings', withTimezone);
    return data;
  },
};

export const scheduledMessagesApi = {
  async list(): Promise<ScheduledMessage[]> {
    if (!isLive('scheduled')) return mockResponse(clone(mockScheduledMessages));
    const { data } = await apiClient.get<ScheduledMessage[]>('/scheduled-messages');
    return data;
  },
  async save(message: Omit<ScheduledMessage, 'id'> & { id?: string }): Promise<ScheduledMessage> {
    if (!isLive('scheduled')) {
      if (message.id) {
        const index = mockScheduledMessages.findIndex((m) => m.id === message.id);
        mockScheduledMessages[index] = message as ScheduledMessage;
        return mockResponse(clone(message as ScheduledMessage));
      }
      const created = { ...message, id: `s${Date.now()}` };
      mockScheduledMessages.push(created);
      return mockResponse(clone(created));
    }
    const { data } = message.id
      ? await apiClient.put<ScheduledMessage>(`/scheduled-messages/${message.id}`, withBasis(message))
      : await apiClient.post<ScheduledMessage>('/scheduled-messages', withBasis(message));
    return data;
  },
  async remove(id: string): Promise<void> {
    if (!isLive('scheduled')) {
      const index = mockScheduledMessages.findIndex((m) => m.id === id);
      if (index >= 0) mockScheduledMessages.splice(index, 1);
      return mockResponse(undefined);
    }
    await apiClient.delete(`/scheduled-messages/${id}`);
  },
};

export interface JourneyStats {
  days: number;
  totalDistanceM: number;
  stopCount: number;
  topPlaces: { name: string; count: number }[];
  /** 그동안 머문 곳 (약 100m 로 묶음, 많이 간 순). 예전 서버는 보내지 않습니다 */
  spots?: { latitude: number; longitude: number; count: number }[];
  /** 머문 곳을 다녀간 순서대로 (오래된 것부터). 지도에서 선으로 잇습니다 (12-15 대표 피그마). 예전 서버는 보내지 않습니다 */
  path?: { latitude: number; longitude: number }[];
}

export const historyApi = {
  /**
   * 알림 내역 = 기기 알림 보관함(로컬 DB, WBS 9.7) + 서버 기록.
   * 받은 알림은 기기에 남기 때문에, 서버 기록이 지워지거나 인터넷이 없어도 지난 알림을 볼 수 있습니다.
   */
  async events(category?: HistoryCategory): Promise<HistoryEvent[]> {
    const local = inbox.list(category);
    const merge = (remote: HistoryEvent[]) => {
      const byId = new Map(local.map((e) => [e.id, e]));
      for (const e of remote) byId.set(e.id, e);
      return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    };

    if (!isLive('me')) {
      return mockResponse(merge(mockHistory.filter((e) => !category || e.category === category)));
    }
    try {
      const { data } = await apiClient.get<HistoryEvent[]>('/me/history', { params: { category } });
      return merge(data);
    } catch (error) {
      // 인터넷이 없으면 기기에 남은 알림만이라도 보여 줍니다
      if (local.length > 0) return local;
      throw error;
    }
  },

  /** 내 최근 7일·30일 합계: 이동 거리, 머문 곳 수, 자주 간 곳 (히스토리 > 장소 기록) */
  async journeyStats(days: 7 | 30): Promise<JourneyStats | null> {
    if (!isLive('location')) return mockResponse(null);
    const { data } = await apiClient.get<JourneyStats>('/me/journey/stats', { params: { days } });
    return data;
  },
  /** 하루 여정. 친구의 이동 경로 공유가 꺼져 있으면 서버가 null (기획: '최근 여정' 미표시) */
  async journey(userId: string): Promise<JourneyDay | null> {
    if (!isLive('location')) {
      if (isMeId(userId)) return mockResponse(mockJourney(userId, mockMe.batteryLevel));
      const friend = mockFriends.find((f) => f.id === userId);
      // 목업: caramel001(f5)은 이동 경로를 공개하지 않은 친구로 가정
      // (여정 공개 여부는 "친구가 나에게" 공유하는지로 서버가 판단. myShareLevel 은 내가 친구에게 공유하는 값이라 무관)
      // 서버 친구 목록(uuid)을 쓰는 동안에는 목업 친구에 없어도 샘플 여정을 보여줍니다
      if (friend?.id === 'f5') return mockResponse(null);
      return mockResponse(mockJourney(userId, friend?.batteryLevel));
    }
    const { data } = await apiClient.get<JourneyDay | null>(`/users/${userId}/journey/today`);
    // 경로를 공개하지 않은 친구면 서버가 null 을 줍니다. 예전 서버는 본문을 비워 보내 '' 가 왔고,
    // 그걸 그대로 돌려줘 이동경로 화면이 stops 를 읽다 죽었습니다 (10-21). 모양이 아니면 모두 "없음"으로
    if (!data || !Array.isArray(data.stops)) return null;
    // 서버의 네이버 주소 변환이 실패하면 주소가 빈 칸으로 옵니다 → 히스토리에 시간만 보이던 것 (10-19)
    const stops = await Promise.all(
      data.stops.map(async (stop) => {
        if (stop.placeName || stop.address) return stop;
        const place = await describeOnDevice(stop);
        return { ...stop, placeName: place.placeName, address: place.address };
      }),
    );
    return { ...data, stops };
  },
};
