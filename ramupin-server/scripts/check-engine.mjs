// 새 위치 엔진 서버 쪽 확인 (위치수집 설계서 v1.0 4~9단계, 12-09)
//   서버를 띄운 상태에서  node scripts/check-engine.mjs
//
//   1. 엔진 전용 토큰을 받는다 (원격 설정 params 포함)
//   2. 엔진 토큰은 위치 보내기·설정 받기에만 쓰이고, 다른 API 에는 거절된다
//   3. 출발 → 이동 → 도착을 보내면 이동 구간(trip)과 체류(stay)가 생긴다
//   4. 위치 없이 생존 신호만 와도 친구 목록의 마지막 연락 시각이 새로워진다 (contactState ok)
//   5. 생존 신호의 폰 통계(stats)가 관리자 지표에 쌓인다 (관리자 토큰이 없으면 건너뜀)
import { call, login, wait } from './dev-login.mjs';

const 지원 = await login('26460002');
const 강한 = await login('26467878');

let failed = 0;
const check = (ok, label) => {
  console.log(`${ok ? '✔' : '✘'} ${label}`);
  if (!ok) failed += 1;
};

// 1. 엔진 토큰
const et = await call('POST', '/locations/engine-token', 지원.accessToken, {});
check(typeof et.token === 'string' && et.params && typeof et.params === 'object', `엔진 토큰·설정 받음 (만료 ${et.expiresAt})`);
const cfg = await call('GET', '/locations/engine-config', et.token);
check(cfg && typeof cfg === 'object', '엔진 토큰으로 설정 받기');

// 2. 다른 API 에는 거절
try {
  await call('GET', '/friends', et.token);
  check(false, '엔진 토큰으로 친구 목록은 거절');
} catch (e) {
  check(/ 40[13] /.test(String(e)), `엔진 토큰으로 친구 목록은 거절 (${String(e).split(' ').slice(2, 3)})`);
}

// 3. 출발 → 이동 → 도착. 지난번 도착한 곳(진행 중 체류)에서 출발해 233m 갔다가, 다음 실행은 되돌아옵니다
const BASE = { latitude: 37.4786, longitude: 126.8776 };
const todayKst = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
const before0 = await call('GET', `/locations/stays-trips?date=${todayKst}`, 지원.accessToken);
const openBefore = before0.stays?.find((s) => !s.endedAt);
const START = openBefore ? { latitude: openBefore.latitude, longitude: openBefore.longitude } : BASE;
const DIR = START.latitude > BASE.latitude + 0.001 ? -1 : 1;
const now = Date.now();
let seq = Math.floor(now / 1000) * 100 + 50;
const pt = (secAgo, dLat, eventType, extra = {}) => ({
  latitude: START.latitude + DIR * dLat,
  longitude: START.longitude,
  accuracy: 8,
  measuredAt: new Date(now - secAgo * 1000).toISOString(),
  seq: seq++,
  eventType,
  engineState: eventType === 'ARRIVE' ? 'STATIONARY' : 'MOVING',
  motionState: 'WALKING',
  speed: 1.4,
  heading: 0,
  ...extra,
});
const trip = [pt(300, 0, 'DEPART')];
for (let i = 1; i <= 20; i++) trip.push(pt(300 - i * 12, i * 0.0001, 'MOVE'));
trip.push(pt(20, 0.0021, 'ARRIVE'));
let r = await call('POST', '/locations', et.token, { sentAt: new Date().toISOString(), points: trip });
check(r.received === trip.length, `출발·이동·도착 ${trip.length}건 받음 (${JSON.stringify(r)})`);
check('watched' in r, `응답에 watched 있음 (${r.watched})`);
await wait(800);
const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
const st = await call('GET', `/locations/stays-trips?date=${today}`, 지원.accessToken);
const last = st.trips?.[st.trips.length - 1];
check(!!last && last.endedAt, `이동 구간 생김 (${st.trips?.length}개, 마지막 ${last?.distanceM}m · 점 ${last?.path?.length ?? last?.pointCount}개)`);
check(!!last && last.distanceM > 150 && last.distanceM < 300, `이동 거리 약 233m (${last?.distanceM}m)`);
const openStay = st.stays?.find((s) => !s.endedAt);
check(!!openStay, `도착 뒤 머무는 곳 생김 (${st.stays?.length}개)`);

// 4. 생존 신호만
await wait(1200);
const beforeList = await call('GET', '/friends', 강한.accessToken);
const before = beforeList.find((f) => f.id === 지원.id);
r = await call('POST', '/locations', et.token, {
  events: [
    {
      seq: seq++,
      eventType: 'HEARTBEAT',
      battery: 77,
      charging: false,
      engineState: 'STATIONARY',
      appVersion: '1.0.4',
      os: 'android 14',
      stats: { gpsOnSec: 42, motionChecks: 3, falseMotion: 1, uploads: 5, uploadFails: 0 },
    },
  ],
});
check(r.events === 1, `생존 신호 받음 (${JSON.stringify(r)})`);
await wait(500);
const afterList = await call('GET', '/friends', 강한.accessToken);
const after = afterList.find((f) => f.id === 지원.id);
check(!!after?.lastContactAt && (!before?.lastContactAt || after.lastContactAt > before.lastContactAt), `마지막 연락 시각 새로워짐 (${after?.lastContactAt})`);
check(after?.contactState === 'ok', `연락 상태 ok (${after?.contactState})`);
check(after?.batteryLevel === 77, `위치 없는 신호의 배터리도 반영 (${after?.batteryLevel})`);

// 5. 공유를 꺼도 마지막 위치는 보임 (20장 Q3, 12-10 대표 결정)
r = await call('POST', '/locations', et.token, { events: [{ seq: seq++, eventType: 'SHARING_OFF', engineState: 'OFF' }] });
await wait(500);
const offList = await call('GET', '/friends', 강한.accessToken);
const off = offList.find((f) => f.id === 지원.id);
check(off?.contactState === 'sharing_off' && !!off?.location, `공유 꺼짐이어도 마지막 위치 보임 (${off?.contactState}, ${off?.location ? '위치 있음' : '위치 없음'})`);
// 다시 켬 (생존 신호)
await call('POST', '/locations', et.token, { events: [{ seq: seq++, eventType: 'HEARTBEAT', battery: 77, engineState: 'STATIONARY' }] });

// 6. 오늘 동선에 체류가 들어감 (원본 + 체류·이동 구간, 20장 Q6)
const j = await call('GET', `/users/${지원.id}/journey/today?date=${today}`, 지원.accessToken).catch((e) => ({ error: String(e) }));
check(Array.isArray(j?.stops) && j.stops.length > 0, `오늘 동선에 머문 곳 있음 (${j?.stops?.length ?? j?.error})`);

console.log(failed ? `\n${failed}개 실패` : '\n모두 통과');
process.exit(failed ? 1 : 0);
