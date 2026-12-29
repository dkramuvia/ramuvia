import { NativeModule, requireNativeModule } from 'expo';

import type { ActivityStatus, EnabledProviders, EngineChecks, EngineSettingsKind, EngineStatus, SatelliteStatus } from './RamupinGps.types';

declare class RamupinGpsModule extends NativeModule<{ onEngineStatus: (status: EngineStatus) => void }> {
  /** 위성 상태 구독 시작. 위치 권한이 없으면 false */
  startSatelliteUpdates(): boolean;
  stopSatelliteUpdates(): void;
  /** 마지막 위성 상태. 아직 못 받았으면 null */
  getSatellites(): SatelliteStatus | null;
  getEnabledProviders(): EnabledProviders;
  /** 신체 활동 인식 권한 (걷기·차량 판별) */
  hasActivityPermission(): boolean;
  /** 활동 인식 구독 시작. 권한이 없으면 false */
  startActivityUpdates(intervalMs: number): Promise<boolean>;
  stopActivityUpdates(): Promise<boolean>;
  /** 마지막으로 감지한 활동. 아직 못 받았으면 null */
  getActivity(): ActivityStatus | null;
  /** 백그라운드 실행 제한·배터리 최적화 상태 */
  getBackgroundState(): { restricted: boolean; optimized: boolean };

  // 위치 엔진 (위치수집 설계서 v1.0, 12-09). 옛 빌드에는 없습니다
  engineAvailable?(): boolean;
  engineConfigure(config: {
    /** 로그인한 사용자 ID. 바뀌면 이전 계정의 토큰·대기열을 버립니다 */
    accountId?: string;
    apiBase?: string;
    token?: string;
    params?: Record<string, number>;
    appVersion?: string;
    notificationTitle?: string;
    notificationBody?: string;
    /** 친구가 실시간으로 보는 중일 때 알림 문구 */
    notificationLiveBody?: string;
  }): boolean;
  /** 지금 연결된 Wi-Fi (못 읽으면 null) */
  engineWifiInfo(): { ssid: string | null; bssid: string | null } | null;
  /** 등록된 집 Wi-Fi */
  engineHomeWifi(): { ssid: string | null; bssids: string[]; latitude: number; longitude: number; accuracy: number } | null;
  /** 집 Wi-Fi 등록(add=true 면 같은 집 공유기 추가)·삭제(null) */
  engineSetHomeWifi(
    config: { ssid: string | null; bssid: string; latitude?: number; longitude?: number; accuracy?: number; add?: boolean } | null,
  ): boolean;
  engineStart(): boolean;
  engineStop(sendOff: boolean): boolean;
  engineSetPaused(paused: boolean): boolean;
  engineStartLive(durationSec: number, intervalSec: number, reason: string): boolean;
  engineStopLive(reason: string): boolean;
  engineFlush(): boolean;
  /** 머무는 중이면 내 위치를 한 번 다시 잼 (앱 열 때). 1.0.12 부터 */
  engineRecheck?(): boolean;
  engineStatus(): EngineStatus;
  engineLog(): string[];
  engineClearLog(): void;
  engineChecks(): Promise<EngineChecks>;
  engineResolveAccuracy(): Promise<boolean>;
  engineOpenSettings(kind: EngineSettingsKind): boolean;
}

export default requireNativeModule<RamupinGpsModule>('RamupinGps');
