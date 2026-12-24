import { describe, expect, it, vi } from 'vitest';

import { LiveService, REFRESH_MAX_PER_HOUR } from './live.service.js';

/** 새로고침에 쓰는 Redis 명령만 흉내 냅니다 (만료는 시험 안에서 직접 지움) */
function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    set: vi.fn(async (key: string, value: string, ...args: unknown[]) => {
      if (args.includes('NX') && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }),
    mget: vi.fn(async (keys: string[]) => keys.map((k) => store.get(k) ?? null)),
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

function setup() {
  const redis = fakeRedis();
  const push = { sendEngineSignal: vi.fn(async () => 1) };
  const location = { engineParamsFor: vi.fn(async () => ({ liveIntervalSec: 5 })) };
  const metrics = { add: vi.fn(async () => undefined) };
  const gateway = {};
  const live = new LiveService(redis as never, gateway as never, push as never, location as never, metrics as never);
  return { live, redis, push };
}

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const ME = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';

describe('지도 열 때 친구 전체 새로고침 (12-24 대표 결정)', () => {
  it('친구 모두에게 한 번 깨우는 푸시를 보내고, 응답없음 판정은 걸지 않는다', async () => {
    const { live, redis, push } = setup();
    expect(await live.refresh(ME, [A, B])).toBe(2);
    expect(push.sendEngineSignal).toHaveBeenCalledWith(A, { type: 'live', reason: 'refresh', durationSec: '30', intervalSec: '5' });
    expect([...redis.store.keys()].some((k) => k.startsWith('loc:check:pending'))).toBe(false);
  });

  it('같은 사람이 30초 안에 지도를 다시 열면 보내지 않는다', async () => {
    const { live, push } = setup();
    await live.refresh(ME, [A]);
    expect(await live.refresh(ME, [A])).toBe(0);
    expect(push.sendEngineSignal).toHaveBeenCalledTimes(1);
  });

  it('다른 친구가 동시에 열어도 같은 사람에게는 1분에 한 번만', async () => {
    const { live, push } = setup();
    await live.refresh(ME, [A]);
    expect(await live.refresh(OTHER, [A, B])).toBe(1);
    expect(push.sendEngineSignal).toHaveBeenLastCalledWith(B, expect.anything());
  });

  it('이미 실시간으로 보내는 친구는 깨우지 않는다', async () => {
    const { live, redis, push } = setup();
    redis.store.set(`loc:live:ack:${A}`, '1');
    expect(await live.refresh(ME, [A])).toBe(0);
    expect(push.sendEngineSignal).not.toHaveBeenCalled();
  });

  it('같은 사람에게 시간당 상한을 넘기지 않는다', async () => {
    const { live, redis, push } = setup();
    for (let i = 0; i < REFRESH_MAX_PER_HOUR + 3; i++) {
      // 간격 제한은 지나갔다고 치고 지웁니다
      redis.store.delete(`loc:refresh:viewer:${ME}`);
      redis.store.delete(`loc:refresh:sent:${A}`);
      await live.refresh(ME, [A], 3_600_000 * 10 + i);
    }
    expect(push.sendEngineSignal).toHaveBeenCalledTimes(REFRESH_MAX_PER_HOUR);
  });
});
