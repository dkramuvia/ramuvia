import { describe, expect, it, vi } from 'vitest';

import { LIVE_PUSH_MAX_PER_HOUR, LiveService } from './live.service.js';

/** LIVE 요청·연장에 쓰는 Redis 명령만 흉내 냅니다 (만료는 시험 안에서 직접 지움) */
function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    set: vi.fn(async (key: string, value: string, ...args: unknown[]) => {
      const prev = store.get(key) ?? null;
      if (args.includes('NX') && store.has(key)) return null;
      store.set(key, value);
      return args.includes('GET') ? prev : 'OK';
    }),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    del: vi.fn(async (...keys: string[]) => keys.filter((k) => store.delete(k)).length),
    mget: vi.fn(async (...args: unknown[]) => (args.flat() as string[]).map((k) => store.get(k) ?? null)),
    multi: () => {
      let key = '';
      const chain = {
        incr: (k: string) => {
          key = k;
          return chain;
        },
        expire: () => chain,
        exec: async () => {
          const n = Number(store.get(key) ?? 0) + 1;
          store.set(key, String(n));
          return [[null, n], [null, 1]];
        },
      };
      return chain;
    },
  };
}

const A = '00000000-0000-4000-8000-00000000000a';

function setup() {
  const redis = fakeRedis();
  const push = { sendEngineSignal: vi.fn(async () => 1) };
  const location = { engineParamsFor: vi.fn(async () => ({ liveIntervalSec: 5, liveMaxDurationSec: 300, liveKeepaliveSec: 60 })) };
  const metrics = { add: vi.fn(async () => undefined) };
  let watching = true;
  const gateway = { hasWatchers: vi.fn(async () => watching) };
  const live = new LiveService(redis as never, gateway as never, push as never, location as never, metrics as never);
  return { live, redis, push, setWatching: (v: boolean) => (watching = v) };
}

describe('LIVE 요청 (지도 보기)', () => {
  it('지도를 닫았다 1분 안에 다시 열어도 바로 깨운다 (12-26 검토)', async () => {
    const { live, push, setWatching } = setup();
    const t0 = 3_600_000 * 10;
    expect(await live.request(A, t0)).toBe(true);
    // 폰이 LIVE 로 답함
    await live.onUpload(A, 1, t0 + 5_000);
    // 지도를 닫음 → 다음 LIVE 좌표에 '보는 사람 없음'
    setWatching(false);
    expect(await live.onUpload(A, 1, t0 + 20_000)).toEqual({ watched: false, liveUntil: null });
    // 30초 뒤 다시 엶 (예전에는 1분 간격 제한에 걸려 1~2분 멈춤)
    setWatching(true);
    expect(await live.request(A, t0 + 30_000)).toBe(true);
    expect(push.sendEngineSignal).toHaveBeenCalledTimes(2);
  });

  it('답이 없는 폰에는 1분 안에 다시 보내지 않는다', async () => {
    const { live, push } = setup();
    const t0 = 3_600_000 * 10;
    await live.request(A, t0);
    expect(await live.request(A, t0 + 30_000)).toBe(false);
    expect(push.sendEngineSignal).toHaveBeenCalledTimes(1);
  });

  it('LIVE 가 아닌 평소 위치가 와도 간격 제한은 그대로다', async () => {
    const { live, push, setWatching } = setup();
    const t0 = 3_600_000 * 10;
    await live.request(A, t0);
    setWatching(false);
    await live.onUpload(A, 0, t0 + 10_000);
    setWatching(true);
    expect(await live.request(A, t0 + 20_000)).toBe(false);
    expect(push.sendEngineSignal).toHaveBeenCalledTimes(1);
  });

  it('닫았다 열기를 반복해도 시간당 상한은 넘지 않는다', async () => {
    const { live, push, setWatching } = setup();
    const t0 = 3_600_000 * 10;
    for (let i = 0; i < LIVE_PUSH_MAX_PER_HOUR + 5; i++) {
      setWatching(true);
      await live.request(A, t0 + i * 1000);
      await live.onUpload(A, 1, t0 + i * 1000 + 100);
      setWatching(false);
      await live.onUpload(A, 1, t0 + i * 1000 + 200);
    }
    expect(push.sendEngineSignal).toHaveBeenCalledTimes(LIVE_PUSH_MAX_PER_HOUR);
  });

  it('보는 중이면 LIVE 좌표마다 연장하고 다시 푸시하지 않는다', async () => {
    const { live, push } = setup();
    const t0 = 3_600_000 * 10;
    await live.request(A, t0);
    const res = await live.onUpload(A, 1, t0 + 5_000);
    expect(res.watched).toBe(true);
    expect(res.liveUntil).toBe(new Date(t0 + 5_000 + 300_000).toISOString());
    expect(await live.request(A, t0 + 70_000)).toBe(false);
    expect(push.sendEngineSignal).toHaveBeenCalledTimes(1);
  });
});
