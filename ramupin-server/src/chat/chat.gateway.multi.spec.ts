import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Server } from 'socket.io';
import { io as connectClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ChatGateway } from './chat.gateway.js';

/**
 * 폰 여러 대를 같이 들고 다닐 때 (12-26 대표 요청: 서로의 지도에서 친구들이 동시에 움직여야 함).
 * 실제 socket.io 서버·클라이언트로, 폰마다 '보는 사람'이면서 '보이는 친구'인 상황을 시험합니다.
 * DB·Redis 만 가짜이고, 인증과 DB 조회에 실제처럼 시간이 걸리게 합니다.
 */

const S23 = '00000000-0000-4000-8000-0000000000a1';
const A38 = '00000000-0000-4000-8000-0000000000a2';
const NOTE = '00000000-0000-4000-8000-0000000000a3';
const PHONES = [S23, A38, NOTE];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 세 사람 모두 서로 친구. friendsAmong 은 물어본 친구 중 본인이 아닌 사람을 돌려줍니다 */
function fakeDb() {
  return {
    selectFrom: (table: string) => {
      const chain: Record<string, unknown> = {};
      let me = '';
      let asked: string[] = [];
      for (const m of ['select', 'innerJoin']) chain[m] = () => chain;
      chain.where = (col: string, _op: string, value: unknown) => {
        if (col === 'f.user_id') me = value as string;
        if (col === 'f.friend_id') asked = value as string[];
        return chain;
      };
      chain.execute = async () => {
        await sleep(10);
        if (!table.startsWith('social.friendships')) return [];
        return asked.filter((id) => id !== me && PHONES.includes(id)).map((friend_id) => ({ friend_id }));
      };
      chain.executeTakeFirst = async () => ({ hide_all: false, hide_until: null });
      return chain;
    },
  };
}

function fakeWatchers() {
  const book = new Map<string, Set<string>>();
  return {
    book,
    touch: async (ids: string[], member: string) => {
      for (const id of ids) book.set(id, new Set([...(book.get(id) ?? []), member]));
    },
    remove: async (ids: string[], member: string) => {
      for (const id of ids) book.get(id)?.delete(member);
    },
    count: async (id: string) => book.get(id)?.size ?? 0,
    viewers: async (id: string) => [...new Set([...(book.get(id) ?? [])].map((m) => m.split('|')[0]))].sort(),
  };
}

describe('폰 여러 대: 서로의 지도에서 동시에 움직임', () => {
  let io: Server;
  let url: string;
  let gateway: ChatGateway;
  const watchers = fakeWatchers();
  const live = vi.fn();
  const clients: ClientSocket[] = [];

  beforeAll(async () => {
    // 토큰 = 사용자 id 로 둡니다. 인증·세션 확인에 시간이 걸리게 합니다
    const jwt = { verifyAsync: async (token: string) => (await sleep(20), { sub: token, sid: 's' }) };
    const sessions = { assertActive: async () => void (await sleep(20)) };
    gateway = new ChatGateway(jwt as never, sessions as never, watchers as never, fakeDb() as never);
    gateway.onApplicationShutdown();
    gateway.onWatchChange(live);
    const http = createServer();
    io = new Server(http, { path: '/ws' });
    (gateway as unknown as { server: Server }).server = io;
    io.on('connection', (socket) => void gateway.handleConnection(socket));
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    for (const c of clients.splice(0)) c.disconnect();
    watchers.book.clear();
    live.mockClear();
  });

  afterAll(async () => {
    await io.close();
  });

  /** 앱(realtime.ts)처럼: 붙자마자 지도에 있는 친구 전체를 watch */
  function openMap(me: string) {
    const client = connectClient(url, { path: '/ws', transports: ['websocket'], auth: { token: me }, forceNew: true });
    const friends = PHONES.filter((id) => id !== me);
    client.on('connect', () => client.emit('watch', { userIds: friends }));
    const moved: string[] = [];
    client.on('friend-location', ({ userId }: { userId: string }) => moved.push(userId));
    clients.push(client);
    return { client, moved };
  }

  const viewersOf = (id: string) => [...new Set([...(watchers.book.get(id) ?? [])].map((m) => m.split('|')[0]))].sort();

  it('세 대가 동시에 지도를 열면 모두 서로를 보는 중이 되고, 세 대 모두 LIVE 를 요청한다', async () => {
    PHONES.forEach(openMap);
    await vi.waitFor(
      () => {
        for (const id of PHONES) expect(viewersOf(id)).toEqual(PHONES.filter((v) => v !== id).sort());
      },
      { timeout: 3000, interval: 10 },
    );
    for (const id of PHONES) expect(live).toHaveBeenCalledWith(id, true);
  });

  it('한 대가 위치를 보내면 나머지 두 대에 동시에 알림이 가고, 자기에게는 가지 않는다', async () => {
    const phones = Object.fromEntries(PHONES.map((id) => [id, openMap(id)]));
    await vi.waitFor(() => expect(viewersOf(S23).length).toBe(2), { timeout: 3000, interval: 10 });
    await vi.waitFor(() => expect(viewersOf(A38).length).toBe(2), { timeout: 3000, interval: 10 });
    await vi.waitFor(() => expect(viewersOf(NOTE).length).toBe(2), { timeout: 3000, interval: 10 });

    // 5초마다 올라오는 위치를 세 대가 번갈아 보낸다고 치고 여러 번
    for (let i = 0; i < 5; i++) for (const id of PHONES) await gateway.emitLocation(id);

    await vi.waitFor(
      () => {
        for (const id of PHONES) {
          const others = PHONES.filter((v) => v !== id);
          for (const o of others) expect(phones[id].moved.filter((m) => m === o).length).toBe(5);
          expect(phones[id].moved.includes(id)).toBe(false);
        }
      },
      { timeout: 3000, interval: 10 },
    );
  });

  it('한 대가 끊겼다 다시 붙어도 계속 서로 보이고, 끊긴 동안에도 다른 폰들끼리는 이어진다', async () => {
    const s23 = openMap(S23);
    const a38 = openMap(A38);
    const note = openMap(NOTE);
    await vi.waitFor(() => expect(viewersOf(A38)).toEqual([NOTE, S23].sort()), { timeout: 3000, interval: 10 });

    // S23 이 지하철·터널 등으로 끊김
    s23.client.io.engine.close();
    await vi.waitFor(() => expect(viewersOf(A38)).toEqual([NOTE]), { timeout: 3000, interval: 10 });
    // 그동안 A38 이 움직이면 노트에는 계속 보입니다
    await gateway.emitLocation(A38);
    await vi.waitFor(() => expect(note.moved).toContain(A38), { timeout: 3000, interval: 10 });

    // 다시 붙으면(앱이 자동 재연결 → 붙자마자 watch) 다시 보는 중
    await vi.waitFor(() => expect(s23.client.connected).toBe(true), { timeout: 15000, interval: 50 });
    await vi.waitFor(() => expect(viewersOf(A38)).toEqual([NOTE, S23].sort()), { timeout: 3000, interval: 10 });
    s23.moved.length = 0;
    await gateway.emitLocation(A38);
    await vi.waitFor(() => expect(s23.moved).toContain(A38), { timeout: 3000, interval: 10 });
    expect(a38.client.connected).toBe(true);
  }, 30_000);

  it('한 대가 지도를 닫아도 다른 폰이 보고 있으면 그 친구는 계속 보는 중이다', async () => {
    const s23 = openMap(S23);
    openMap(A38);
    openMap(NOTE);
    await vi.waitFor(() => expect(viewersOf(A38)).toEqual([NOTE, S23].sort()), { timeout: 3000, interval: 10 });

    s23.client.emit('unwatch');
    await vi.waitFor(() => expect(viewersOf(A38)).toEqual([NOTE]), { timeout: 3000, interval: 10 });
    expect(await gateway.hasWatchers(A38)).toBe(true);
    // S23 자신은 여전히 A38·노트가 보고 있습니다
    expect(viewersOf(S23)).toEqual([A38, NOTE].sort());
  });
});
