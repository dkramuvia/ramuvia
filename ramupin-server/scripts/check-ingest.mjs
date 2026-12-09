// 위치 수신 규칙 확인 (위치수집 최적화 설계서 v1.0 12.2, 시나리오 T8 서버 쪽)
//   서버를 띄운 상태에서  node scripts/check-ingest.mjs
//
// T8: 비행기 모드 30분 뒤 해제 — 앱은 최신 좌표를 먼저, 쌓인 것을 뒤이어 보냅니다.
//   1. 최신 좌표가 현재 위치가 된다
//   2. 뒤이어 온 오래된 좌표가 현재 위치를 덮지 않는다 (규칙 3)
//   3. 같은 seq 를 다시 보내면 중복으로 무시된다 (규칙 1)
//   4. 먼 미래 시각은 받은 시각으로 고쳐 받는다 (규칙 2)
//   5. 튀는 좌표는 현재 위치가 되지 않는다 (규칙 4)
//   6. 위치 없는 생존 신호만 보내도 받는다 (설계서 8.4)
import { call, login, wait } from './dev-login.mjs';

const 지원 = await login('26460002');
const 강한 = await login('26467878');

const HOME = { latitude: 37.4786, longitude: 126.8776 };
const now = Date.now();
const at = (minAgo) => new Date(now - minAgo * 60_000).toISOString();
// seq 는 실행마다 다르게 (같은 세션에 이전 실행의 seq 가 남아 있습니다)
let seq = Math.floor(now / 1000) * 100;
const point = (minAgo, dLat = 0, extra = {}) => ({
  latitude: HOME.latitude + dLat,
  longitude: HOME.longitude,
  accuracy: 10,
  measuredAt: at(minAgo),
  seq: seq++,
  eventType: 'MOVE',
  engineState: 'MOVING',
  ...extra,
});

let failed = 0;
const check = (ok, label) => {
  console.log(`${ok ? '✔' : '✘'} ${label}`);
  if (!ok) failed += 1;
};

/** 강한이 보는 지원의 현재 위치 */
async function friendNow() {
  const list = await call('GET', '/friends', 강한.accessToken);
  const items = Array.isArray(list) ? list : (list.items ?? list.friends ?? []);
  const f = items.find((x) => x.id === 지원.id);
  return f?.location ?? null;
}

// 1. 최신 좌표 먼저
const latest = point(0, 0.001);
let r = await call('POST', '/locations', 지원.accessToken, { sentAt: new Date().toISOString(), points: [latest] });
check(r.received === 1, `최신 좌표 받음 (${JSON.stringify(r)})`);
await wait(500);
let loc = await friendNow();
check(loc && Math.abs(loc.latitude - latest.latitude) < 1e-6, '최신 좌표가 현재 위치');

// 2. 쌓여 있던 30분 치가 뒤이어 옴
const backlog = Array.from({ length: 30 }, (_, i) => point(30 - i, i * 0.00001));
r = await call('POST', '/locations', 지원.accessToken, { points: backlog });
check(r.received === 30, `밀린 좌표 30건 받음 (${JSON.stringify(r)})`);
await wait(500);
loc = await friendNow();
check(loc && Math.abs(loc.latitude - latest.latitude) < 1e-6, '오래된 좌표가 현재 위치를 덮지 않음');

// 3. 같은 묶음 재전송 (응답을 못 받은 앱)
r = await call('POST', '/locations', 지원.accessToken, { points: backlog });
check(r.received === 0 && r.duplicates === 30, `같은 seq 재전송은 중복 처리 (${JSON.stringify(r)})`);

// 4. 폰 시계가 1시간 빠름
r = await call('POST', '/locations', 지원.accessToken, { points: [point(-60, 0.0011)] });
check(r.received === 1 && r.corrected === 1, `미래 시각은 받은 시각으로 보정 (${JSON.stringify(r)})`);
await wait(500);
loc = await friendNow();
check(loc && Date.parse(loc.updatedAt) <= Date.now() + 1000, `현재 위치 시각이 미래가 아님 (${loc?.updatedAt})`);

// 5. 1초 뒤 서울 → 부산 (튀는 값)
const before = await friendNow();
r = await call('POST', '/locations', 지원.accessToken, { points: [{ ...point(0, 0), latitude: 35.1796, longitude: 129.0756, measuredAt: new Date(Date.now() + 2000).toISOString() }] });
await wait(500);
loc = await friendNow();
check(r.received === 1 && loc && Math.abs(loc.latitude - before.latitude) < 1e-6, '튀는 좌표는 현재 위치가 되지 않음 (이력에는 남음)');

// 6. 위치 없는 생존 신호
r = await call('POST', '/locations', 지원.accessToken, {
  events: [{ seq: seq++, eventType: 'HEARTBEAT', battery: 80, charging: false, engineState: 'STATIONARY', lastMeasuredAt: latest.measuredAt, appVersion: '1.0.4', os: 'android 14' }],
});
check(r.events === 1, `생존 신호 받음 (${JSON.stringify(r)})`);

// 빈 요청은 400
try {
  await call('POST', '/locations', 지원.accessToken, { points: [] });
  check(false, '빈 요청은 400');
} catch (e) {
  check(String(e).includes(' 400 '), '빈 요청은 400');
}

console.log(failed ? `\n${failed}개 실패` : '\n모두 통과');
process.exit(failed ? 1 : 0);
