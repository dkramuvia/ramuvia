import type {
  ActivityStatus,
  ActivityType,
  EnabledProviders,
  EngineChecks,
  EngineFix,
  EngineMotion,
  EngineSettingsKind,
  EngineStateName,
  EngineStatus,
  SatelliteStatus,
} from './src/RamupinGps.types';

/**
 * GPS 부가 정보 (WBS 2.2·2.3): 위성 수, 신호 강도, 위치 제공자.
 * expo-location 에 없는 값이라 안드로이드 API 를 직접 부릅니다.
 *
 * 주의: 이 모듈은 네이티브 코드라 개발 빌드를 다시 만들어야 동작합니다.
 * 아직 안 들어간 빌드에서도 앱이 죽지 않도록, 모듈이 없으면 조용히 빈 값을 돌려줍니다.
 */

type GpsNative = {
  startSatelliteUpdates(): boolean;
  stopSatelliteUpdates(): void;
  getSatellites(): SatelliteStatus | null;
  getEnabledProviders(): EnabledProviders;
  hasActivityPermission(): boolean;
  startActivityUpdates(intervalMs: number): Promise<boolean>;
  stopActivityUpdates(): Promise<boolean>;
  getActivity(): ActivityStatus | null;
  getBackgroundState?(): { restricted: boolean; optimized: boolean };
};

let native: GpsNative | null = null;
/** 위치 엔진까지 포함한 전체 모듈 (이벤트 구독용) */
let engineNative: EngineNative | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = (require('./src/RamupinGpsModule') as { default: GpsNative & EngineNative }).default;
  native = mod;
  engineNative = typeof mod.engineAvailable === 'function' ? mod : null;
} catch {
  native = null;
}

type EngineNative = {
  engineAvailable(): boolean;
  engineConfigure(config: Record<string, unknown>): boolean;
  engineStart(): boolean;
  engineStop(sendOff: boolean): boolean;
  engineSetPaused(paused: boolean): boolean;
  engineStartLive(durationSec: number, intervalSec: number, reason: string): boolean;
  engineStopLive(reason: string): boolean;
  engineFlush(): boolean;
  /** 머무는 중이면 내 위치를 한 번 다시 잼 (앱 열 때). 1.0.12 부터 — 옛 빌드엔 없음 */
  engineRecheck?(): boolean;
  engineStatus(): EngineStatus;
  engineLog(): string[];
  engineClearLog(): void;
  engineChecks(): Promise<EngineChecks>;
  engineResolveAccuracy(): Promise<boolean>;
  engineOpenSettings(kind: EngineSettingsKind): boolean;
  /** 집 Wi-Fi (설계서 20장 Q8) */
  engineWifiInfo(): { ssid: string | null; bssid: string | null } | null;
  engineHomeWifi(): { ssid: string | null; bssids: string[]; latitude: number; longitude: number; accuracy: number } | null;
  engineSetHomeWifi(
    config: { ssid: string | null; bssid: string; latitude?: number; longitude?: number; accuracy?: number; add?: boolean } | null,
  ): boolean;
  addListener(event: 'onEngineStatus', listener: (status: EngineStatus) => void): { remove(): void };
};

/**
 * 네이티브 위치 엔진 (위치수집 설계서 v1.0). 안드로이드 새 빌드에만 있습니다.
 * 없으면(아이폰·옛 빌드) null — 이때는 예전 expo-location 수집을 씁니다
 */
export const locationEngine: EngineNative | null = engineNative;

/** 네이티브 모듈이 이 빌드에 들어 있는지 */
export const isGpsModuleAvailable = () => native !== null;

export function startSatelliteUpdates(): boolean {
  try {
    return native?.startSatelliteUpdates() ?? false;
  } catch {
    return false;
  }
}

export function stopSatelliteUpdates(): void {
  try {
    native?.stopSatelliteUpdates();
  } catch {
    // 구독이 없으면 무시
  }
}

export function getSatellites(): SatelliteStatus | null {
  try {
    return native?.getSatellites() ?? null;
  } catch {
    return null;
  }
}

export function getEnabledProviders(): EnabledProviders | null {
  try {
    return native?.getEnabledProviders() ?? null;
  } catch {
    return null;
  }
}

/** 활동 인식 권한이 있는지 (없으면 구독해도 아무것도 안 옵니다) */
export function hasActivityPermission(): boolean {
  try {
    return native?.hasActivityPermission() ?? false;
  } catch {
    return false;
  }
}

/** 활동 인식 구독 시작 (걷기·자전거·차량·정지) */
export async function startActivityUpdates(intervalMs: number): Promise<boolean> {
  try {
    return (await native?.startActivityUpdates(intervalMs)) ?? false;
  } catch {
    return false;
  }
}

export async function stopActivityUpdates(): Promise<void> {
  try {
    await native?.stopActivityUpdates();
  } catch {
    // 구독이 없으면 무시
  }
}

/** 마지막으로 감지한 활동. 아직 못 받았거나 모듈이 없으면 null */
export function getActivity(): ActivityStatus | null {
  try {
    return native?.getActivity() ?? null;
  } catch {
    return null;
  }
}

/**
 * 백그라운드 실행 상태 (대표 리포트 4차). restricted = 배터리 '제한' 이라 화면이 꺼지면 위치가 안 감.
 * 모듈이 없는 옛 빌드·아이폰은 null
 */
export function getBackgroundState(): { restricted: boolean; optimized: boolean } | null {
  try {
    return native?.getBackgroundState?.() ?? null;
  } catch {
    return null;
  }
}

export type { ActivityStatus, ActivityType, EnabledProviders, EngineChecks, EngineFix, EngineMotion, EngineSettingsKind, EngineStateName, EngineStatus, SatelliteStatus };
