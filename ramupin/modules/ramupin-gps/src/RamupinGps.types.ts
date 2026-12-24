/** 위성 상태 (WBS 2.3) */
export interface SatelliteStatus {
  /** 하늘에서 보이는 위성 수 */
  satellitesVisible: number;
  /** 실제로 내 위치 계산에 쓰인 위성 수. 실내에서는 0 일 수 있습니다 */
  satellitesUsed: number;
  /** 쓰인 위성들의 평균 신호 세기 (dB-Hz). 30 이상이면 좋은 편, 못 받았으면 null */
  signalStrength: number | null;
}

/** 지금 켜져 있는 위치 제공자 (WBS 2.2) */
export interface EnabledProviders {
  /** GPS 위성 */
  gps: boolean;
  /** 기지국·Wi-Fi 기반 */
  network: boolean;
}

/** 지금 무엇을 하고 있는지 (WBS 2.3, 8.6) */
export type ActivityType = 'still' | 'walking' | 'running' | 'bicycle' | 'vehicle' | 'tilting' | 'unknown';

export interface ActivityStatus {
  type: ActivityType;
  /** 0~100. 낮으면 안드로이드도 확신하지 못한다는 뜻이라 그대로 믿으면 안 됩니다 */
  confidence: number;
  /** 감지 시각 (epoch ms) */
  detectedAt: number;
}

/** 위치 엔진 상태 (위치수집 설계서 v1.0 3.2) */
export type EngineStateName = 'OFF' | 'STATIONARY' | 'MOTION_CHECK' | 'MOVING' | 'STOP_CHECK';
export type EngineMotion = 'STATIONARY' | 'WALKING' | 'RUNNING' | 'CYCLING' | 'VEHICLE' | 'UNKNOWN';

export interface EngineFix {
  lat: number;
  lng: number;
  acc: number;
  /** 측정 시각 epoch ms */
  t: number;
  spd: number | null;
  brg: number | null;
}

export interface EngineStatus {
  enabled: boolean;
  paused: boolean;
  running: boolean;
  state: EngineStateName;
  motion: EngineMotion;
  live: boolean;
  liveReason: string | null;
  /** 지금 자리에 머물기 시작한 시각 epoch ms */
  stationarySince: number | null;
  anchor: EngineFix | null;
  lastFix: EngineFix | null;
  /** lastFix 에 속도가 없을 때 엔진이 최근 좌표로 낸 평균 속도 (m/s). 이동 중에만 (지하철 지하 등) */
  estSpeed?: number | null;
  /** 아직 서버로 못 보낸 개수 */
  queued: number;
  lastUploadAt: number;
  lastUploadError: string | null;
  tokenRejected: boolean;
  hasToken: boolean;
  /** 등록한 집 Wi-Fi 에 연결돼 있음 (설계서 20장 Q8) */
  atHome?: boolean;
}

/** 위치 상태 점검 (설계서 15장) */
export interface EngineChecks {
  locationAlways: boolean;
  locationWhileUsing: boolean;
  precise: boolean;
  locationServices: boolean;
  googleAccuracy: boolean;
  wifi: boolean;
  wifiScanAlways: boolean;
  bluetooth: boolean | null;
  activity: boolean;
  batteryOptimizationIgnored: boolean;
  backgroundRestricted: boolean;
  powerSaving: boolean;
  notifications: boolean;
  manufacturer: string;
}

export type EngineSettingsKind = 'app' | 'location' | 'wifi' | 'bluetooth' | 'battery' | 'powerSaving' | 'notifications';
