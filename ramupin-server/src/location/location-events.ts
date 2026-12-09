/** 위치수집 설계서 v1.0 8.4 의 값 목록 (12-09) */
export const LOCATION_EVENTS = ['DEPART', 'MOVE', 'ARRIVE', 'HEARTBEAT', 'LIVE', 'LOW_BATTERY', 'SHARING_OFF', 'PERMISSION_CHANGED'] as const;
export const MOTION_STATES = ['STATIONARY', 'WALKING', 'RUNNING', 'CYCLING', 'VEHICLE', 'UNKNOWN'] as const;
/** 설계서 3.2 위치 엔진 상태 */
export const ENGINE_STATES = ['OFF', 'STATIONARY', 'MOTION_CHECK', 'MOVING', 'STOP_CHECK', 'LIVE'] as const;

export type LocationEvent = (typeof LOCATION_EVENTS)[number];
