import { describe, expect, it } from 'vitest';

import { detect, type StatusSnapshot } from '../anomaly/anomaly.rules.js';
import { contactStatus } from '../friends/friends.module.js';
import { dominantMode, haversineM, pathDistanceM, simplifyPath, type PathPoint } from './trip-path.js';

/**
 * 위치수집 설계서 v1.0 4·8단계 (12-09)
 *   - 11장: 생존 신호만 와도 신호 두절이 아니다 / 갱신 지연 · 연락 확인 필요 / 공유 꺼짐
 *   - 12.3: 이동 구간 경로 단순화 (Douglas-Peucker)
 */

const NOW = new Date('2026-12-09T03:00:00Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

describe('이상징후: 신호 두절은 마지막 연락으로 잰다 (설계서 11장)', () => {
  const base: StatusSnapshot = {
    lastMeasuredAt: minutesAgo(3 * 60),
    lastBattery: 80,
    lastCharging: false,
    fixedSince: minutesAgo(5 * 60),
    batteryZeroSince: null,
  };

  it('옛 앱(연락 시각 없음): 위치가 3시간 없으면 두절', () => {
    expect(detect(base, NOW)[0]?.track).toBe('no_signal_still');
  });

  it('새 엔진: 위치는 3시간 없어도 생존 신호가 10분 전에 왔으면 두절이 아니다', () => {
    const found = detect({ ...base, lastContactAt: minutesAgo(10), engineHeartbeatSec: 1800 }, NOW);
    expect(found.some((f) => f.track === 'no_signal' || f.track === 'no_signal_still')).toBe(false);
  });

  it('새 엔진: 연락이 40분 끊긴 것은 갱신 지연(생존 주기 × 2 = 60분) 전이라 울리지 않는다', () => {
    const found = detect({ ...base, lastContactAt: minutesAgo(40), engineHeartbeatSec: 1800 }, NOW);
    expect(found.some((f) => f.track.startsWith('no_signal'))).toBe(false);
  });

  it('새 엔진: 연락이 70분 끊기면 1h 단계, 한자리에 오래 있었으면 no_signal_still', () => {
    const found = detect({ ...base, lastContactAt: minutesAgo(70), engineHeartbeatSec: 1800 }, NOW);
    expect(found).toEqual([{ track: 'no_signal_still', stage: '1h' }]);
  });

  it('옛 앱은 30분 단계 그대로', () => {
    const found = detect({ ...base, lastMeasuredAt: minutesAgo(35), fixedSince: minutesAgo(36) }, NOW);
    expect(found).toEqual([{ track: 'no_signal', stage: '30m' }]);
  });
});

describe('친구 목록 상태 (설계서 11장)', () => {
  const now = NOW.getTime();
  const threshold = { staleMs: 60 * 60_000, noContactMs: 2 * 60 * 60_000 };
  const loc = { latitude: 37.5, longitude: 127, accuracy: 10, speed: null, battery: 50, measuredAt: minutesAgo(5 * 60).toISOString(), moving: false };
  const contact = (minutes: number, eventType: string, extra: object = {}) => ({
    at: minutesAgo(minutes).toISOString(),
    eventType,
    lastMeasuredAt: loc.measuredAt,
    battery: 50,
    charging: false,
    motionState: 'STATIONARY',
    engineState: 'STATIONARY',
    permission: null,
    appVersion: null,
    os: null,
    ...extra,
  });

  it('위치는 5시간 전이어도 생존 신호가 20분 전이면 ok, 마지막 연락은 생존 신호 시각', () => {
    const s = contactStatus(loc, contact(20, 'HEARTBEAT'), threshold, now);
    expect(s?.contactState).toBe('ok');
    expect(s?.lastContactAt).toBe(minutesAgo(20).toISOString());
  });

  it('연락이 61분 없으면 stale, 121분이면 no_contact', () => {
    expect(contactStatus(loc, contact(61, 'HEARTBEAT'), threshold, now)?.contactState).toBe('stale');
    expect(contactStatus(loc, contact(121, 'HEARTBEAT'), threshold, now)?.contactState).toBe('no_contact');
  });

  it('확인 푸시에 60초 안에 답이 없으면 no_response (12-15 대표 결정), 2시간 넘으면 no_contact 가 먼저', () => {
    const s = contactStatus(loc, contact(40, 'HEARTBEAT'), threshold, now, minutesAgo(5));
    expect(s?.contactState).toBe('no_response');
    expect(s?.noResponseSince).toBe(minutesAgo(5).toISOString());
    expect(contactStatus(loc, contact(121, 'HEARTBEAT'), threshold, now, minutesAgo(5))?.contactState).toBe('no_contact');
    // 응답없음 뒤에 연락이 왔으면 (키가 아직 남아 있어도) 응답한 것
    expect(contactStatus(loc, contact(1, 'HEARTBEAT'), threshold, now, minutesAgo(5))?.contactState).toBe('ok');
  });

  it('배터리 부족 신호', () => {
    expect(contactStatus(loc, contact(1, 'LOW_BATTERY'), threshold, now)?.contactState).toBe('low_battery');
  });

  it('공유 꺼짐은 그 뒤 위치가 없을 때만', () => {
    expect(contactStatus(loc, contact(1, 'SHARING_OFF'), threshold, now)?.contactState).toBe('sharing_off');
    const later = { ...loc, measuredAt: minutesAgo(0).toISOString() };
    expect(contactStatus(later, contact(1, 'SHARING_OFF'), threshold, now)?.contactState).toBe('ok');
  });

  it('권한이 항상 허용이 아니거나 정확한 위치가 꺼져 있으면 정확도 낮음', () => {
    expect(contactStatus(loc, contact(1, 'HEARTBEAT', { permission: { location: 'while_using', precise: true } }), threshold, now)?.lowAccuracy).toBe(true);
    expect(contactStatus(loc, contact(1, 'HEARTBEAT', { permission: { location: 'always', precise: false } }), threshold, now)?.lowAccuracy).toBe(true);
    expect(contactStatus(loc, contact(1, 'HEARTBEAT', { permission: { location: 'always', precise: true } }), threshold, now)?.lowAccuracy).toBeUndefined();
  });

  it('아무 기록도 없으면 null', () => {
    expect(contactStatus(undefined, undefined, threshold, now)).toBeNull();
  });
});

describe('이동 구간 경로 단순화 (설계서 12.3)', () => {
  const t0 = NOW.getTime();
  // 북쪽으로 곧게 1km (10m 간격 100점) 뒤 동쪽으로 꺾어 500m
  const straight: PathPoint[] = Array.from({ length: 101 }, (_, i) => [37.5 + (i * 10) / 111_000, 127, t0 + i * 1000]);
  const east: PathPoint[] = Array.from({ length: 50 }, (_, i) => [37.5 + 1000 / 111_000, 127 + ((i + 1) * 10) / 88_000, t0 + (101 + i) * 1000]);

  it('직선은 양 끝만 남는다', () => {
    expect(simplifyPath(straight)).toHaveLength(2);
  });

  it('꺾인 곳은 남는다 (끝 + 꺾임 + 끝)', () => {
    const simplified = simplifyPath([...straight, ...east]);
    expect(simplified).toHaveLength(3);
    expect(simplified[1][2]).toBe(t0 + 100 * 1000);
  });

  it('허용 오차(15m) 안의 흔들림은 지운다', () => {
    const wobbly: PathPoint[] = straight.map(([lat, lng, t], i) => [lat, lng + (i % 2 ? 6 : -6) / 88_000, t]);
    expect(simplifyPath(wobbly).length).toBeLessThan(5);
  });

  it('길이는 단순화 전 경로로 잰다 (≈1.5km)', () => {
    const d = pathDistanceM([...straight, ...east]);
    expect(d).toBeGreaterThan(1450);
    expect(d).toBeLessThan(1560);
  });

  it('하버사인: 위도 0.01도 ≈ 1.11km', () => {
    expect(haversineM([37.5, 127, 0], [37.51, 127, 0])).toBeCloseTo(1112, -1);
  });

  it('주된 이동 수단은 정지·모름을 빼고 가장 많이 나온 것', () => {
    expect(dominantMode(['WALKING', 'VEHICLE', 'VEHICLE', 'STATIONARY', 'STATIONARY', 'STATIONARY', null])).toBe('VEHICLE');
    expect(dominantMode([])).toBeNull();
  });
});
