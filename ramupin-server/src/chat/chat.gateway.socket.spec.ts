import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Server } from 'socket.io';
import { io as connectClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ChatGateway } from './chat.gateway.js';

/**
 * 실제 socket.io 서버·클라이언트로 하는 시험 (12-26 검토).
 * 앱처럼 연결되자마자 'watch' 를 보내고, 서버 인증·DB 가 늦게 끝나도 보는 중으로 기록되는지 봅니다.
 * DB·Redis 만 가짜이고, 인증과 DB 조회에 실제처럼 시간이 걸리게 합니다.
 */

const ME = '00000000-0000-4000-8000-000000000001';
const A = '00000000-0000-4000-8000-00000000000a';
const ROUNDS = 15;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeDb() {
  return {
    selectFrom: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'innerJoin', 'where']) chain[m] = () => chain;
      chain.execute = async () => {
        await sleep(20);
        return table.startsWith('social.friendships') ? [{ friend_id: A }] : [];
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
    viewers: async (id: string) => [...(book.get(id) ?? [])].map((m) => m.split('|')[0]),
  };
}

describe('실제 소켓: 연결 직후 watch', () => {
  let io: Server;
  let url: string;
  const watchers = fakeWatchers();
  const live = vi.fn();
  let gateway: ChatGateway;

  beforeAll(async () => {
    // 토큰 확인·세션 확인에 시간이 걸리게 합니다 (운영에서는 Redis·DB 를 다녀옴)
    const jwt = { verifyAsync: async () => (await sleep(30), { sub: ME, sid: 's1' }) };
    const sessions = { assertActive: async () => void (await sleep(30)) };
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

  afterAll(async () => {
    await io.close();
  });

  it(`${ROUNDS}번 연결해도 매번 보는 중으로 기록되고, 끊으면 지워진다`, async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const client: ClientSocket = connectClient(url, { path: '/ws', transports: ['websocket'], auth: { token: 't' }, forceNew: true });
      // 앱(realtime.ts)과 똑같이: 붙자마자 보던 친구를 알림
      client.on('connect', () => client.emit('watch', { userIds: [A] }));
      await vi.waitFor(() => expect(watchers.book.get(A)?.size ?? 0).toBe(1), { timeout: 3000, interval: 10 });

      client.disconnect();
      await vi.waitFor(() => expect(watchers.book.get(A)?.size ?? 0).toBe(0), { timeout: 3000, interval: 10 });
    }
    expect(live).toHaveBeenCalledWith(A, true);
  }, 60_000);
});
