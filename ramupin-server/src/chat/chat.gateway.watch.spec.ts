import { describe, expect, it, vi } from 'vitest';

import { ChatGateway } from './chat.gateway.js';

/**
 * 친구 지도 보기(watch) 처리 시험 (12-26 검토).
 * 연결 직후 보낸 'watch' 가 인증이 끝나기 전에 도착해 버려지던 문제와, 겹치는 요청·오류 처리를 확인합니다.
 */

const ME = '00000000-0000-4000-8000-000000000001';
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

type Handler = (...args: unknown[]) => unknown;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** socket.io 소켓 흉내: 받는 쪽이 없을 때 온 이벤트는 실제처럼 버립니다 */
function fakeSocket(id = 'sock-1') {
  const handlers = new Map<string, Handler[]>();
  const rooms = new Set<string>();
  const socket = {
    id,
    connected: true,
    data: {} as Record<string, unknown>,
    handshake: { auth: { token: 't' }, query: {} },
    rooms,
    emitted: [] as [string, unknown][],
    on: (event: string, fn: Handler) => {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
      return socket;
    },
    emit: (event: string, payload?: unknown) => {
      socket.emitted.push([event, payload]);
      return true;
    },
    join: vi.fn(async (room: string) => void rooms.add(room)),
    leave: vi.fn(async (room: string) => void rooms.delete(room)),
    disconnect: vi.fn(() => {
      socket.connected = false;
    }),
    /** 앱이 보낸 이벤트가 서버에 도착 */
    receive: (event: string, payload?: unknown) => {
      for (const fn of handlers.get(event) ?? []) void fn(payload);
    },
    /** 연결이 끊김 */
    drop: () => {
      socket.connected = false;
      for (const fn of handlers.get('disconnect') ?? []) void fn();
    },
  };
  return socket;
}

/** 쿼리 빌더 흉내. 표 이름에 따라 결과를 돌려줍니다 */
function fakeDb(opts: { friends: string[]; hidden?: string[]; friendsError?: () => Error | null }) {
  return {
    selectFrom: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'innerJoin']) chain[m] = () => chain;
      let asked: string[] | null = null;
      chain.execute = async () => {
        if (table.startsWith('social.friendships')) {
          const err = opts.friendsError?.();
          if (err) throw err;
          return opts.friends.filter((id) => !asked || asked.includes(id)).map((friend_id) => ({ friend_id }));
        }
        return [];
      };
      chain.executeTakeFirst = async () => ({ hide_all: false, hide_until: null });
      // 요청한 친구 목록과, 사람마다 다른 숨김 여부를 where 에서 받아 둡니다
      chain.where = (col: string, _op: string, value: unknown) => {
        if (col === 'f.friend_id') asked = value as string[];
        if (table === 'member.users' && col === 'id') {
          const hidden = (opts.hidden ?? []).includes(value as string);
          chain.executeTakeFirst = async () => ({ hide_all: hidden, hide_until: null });
        }
        return chain;
      };
      return chain;
    },
  };
}

/** 보는 사람 장부 흉내 (Redis 대신 메모리) */
function fakeWatchers() {
  const book = new Map<string, Set<string>>();
  return {
    book,
    touch: vi.fn(async (ids: string[], member: string) => {
      for (const id of ids) book.set(id, new Set([...(book.get(id) ?? []), member]));
    }),
    remove: vi.fn(async (ids: string[], member: string) => {
      for (const id of ids) book.get(id)?.delete(member);
    }),
    count: async (id: string) => book.get(id)?.size ?? 0,
    viewers: async (id: string) => [...(book.get(id) ?? [])].map((m) => m.split('|')[0]),
  };
}

function setup(opts: Parameters<typeof fakeDb>[0] & { verify?: Promise<unknown> }) {
  const jwt = { verifyAsync: vi.fn(() => opts.verify ?? Promise.resolve({ sub: ME, sid: 's1' })) };
  const sessions = { assertActive: vi.fn(async () => undefined) };
  const watchers = fakeWatchers();
  const gateway = new ChatGateway(jwt as never, sessions as never, watchers as never, fakeDb(opts) as never);
  gateway.onApplicationShutdown();
  (gateway as unknown as { server: unknown }).server = { to: () => ({ emit: () => true }), sockets: { sockets: new Map() } };
  const live = vi.fn();
  gateway.onWatchChange(live);
  return { gateway, watchers, live, jwt };
}

/** 처리 대기열이 비도록 잠깐 기다립니다 */
const settle = () => new Promise((r) => setTimeout(r, 10));

describe('친구 지도 보기 (watch)', () => {
  it('인증이 끝나기 전에 도착한 watch 도 인증 뒤에 처리한다 (예전에는 버려짐)', async () => {
    const verify = deferred<unknown>();
    const { gateway, watchers, live } = setup({ friends: [A, B], verify: verify.promise });
    const socket = fakeSocket();

    const connecting = gateway.handleConnection(socket as never);
    // 앱은 소켓이 붙자마자 보냅니다
    socket.receive('watch', { userIds: [A, B] });
    await settle();
    expect(watchers.touch).not.toHaveBeenCalled();

    verify.resolve({ sub: ME, sid: 's1' });
    await connecting;
    await settle();

    expect(watchers.touch).toHaveBeenCalledWith([A, B], `${ME}|sock-1`);
    expect(socket.rooms.has(`watch:${A}`)).toBe(true);
    expect(live).toHaveBeenCalledWith(A, true);
    expect(live).toHaveBeenCalledWith(B, true);
    expect(socket.emitted.some(([e]) => e === 'ready')).toBe(true);
  });

  it('토큰이 틀리면 먼저 온 watch 는 처리하지 않는다', async () => {
    const { gateway, watchers } = setup({ friends: [A], verify: Promise.reject(new Error('bad')) });
    const socket = fakeSocket();
    const connecting = gateway.handleConnection(socket as never);
    socket.receive('watch', { userIds: [A] });
    await connecting;
    await settle();
    expect(watchers.touch).not.toHaveBeenCalled();
    expect(socket.disconnect).toHaveBeenCalled();
  });

  it('처리 중 오류가 나도 서버가 죽지 않고 다음 요청은 처리한다', async () => {
    let fail = true;
    const { gateway, watchers } = setup({ friends: [A], friendsError: () => (fail ? new Error('db down') : null) });
    const socket = fakeSocket();
    await gateway.handleConnection(socket as never);

    socket.receive('watch', { userIds: [A] });
    await settle();
    expect(watchers.touch).not.toHaveBeenCalled();

    fail = false;
    socket.receive('watch', { userIds: [A] });
    await settle();
    expect(watchers.touch).toHaveBeenCalledWith([A], `${ME}|sock-1`);
  });

  it('watch 처리 중에 연결이 끊겨도 보는 중으로 남지 않는다', async () => {
    const { gateway, watchers } = setup({ friends: [A] });
    const socket = fakeSocket();
    await gateway.handleConnection(socket as never);

    socket.receive('watch', { userIds: [A] });
    socket.drop();
    await settle();

    expect(watchers.book.get(A)?.size ?? 0).toBe(0);
  });

  it('겹쳐 온 watch 는 마지막 목록이 남는다', async () => {
    const { gateway } = setup({ friends: [A, B] });
    const socket = fakeSocket();
    await gateway.handleConnection(socket as never);

    socket.receive('watch', { userIds: [A, B] });
    socket.receive('watch', { userIds: [B] });
    await settle();

    expect(socket.data.watching).toEqual([B]);
    expect(socket.rooms.has(`watch:${A}`)).toBe(false);
    expect(socket.rooms.has(`watch:${B}`)).toBe(true);
  });

  it('숨김 모드인 친구는 LIVE 로 깨우지 않는다', async () => {
    const { gateway, live } = setup({ friends: [A, B], hidden: [A] });
    const socket = fakeSocket();
    await gateway.handleConnection(socket as never);

    socket.receive('watch', { userIds: [A, B] });
    await settle();

    expect(live).not.toHaveBeenCalledWith(A, true);
    expect(live).toHaveBeenCalledWith(B, true);
  });
});
