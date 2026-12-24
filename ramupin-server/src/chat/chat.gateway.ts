import { Inject, Injectable, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';

import type { AccessTokenPayload } from '../auth/session.service.js';
import { SessionService } from '../auth/session.service.js';
import { MAIN_DB, type MainDb } from '../database/main-database.module.js';
import type { ChatMessageResponse } from './chat.service.js';
import { WatchRegistry, watchMember } from './watch.registry.js';

/**
 * 실시간 전달 (WBS 7.5).
 * 앱은 로그인 토큰으로 연결하고, 내가 속한 방에 자동으로 들어갑니다.
 * 방 이름은 `room:{groupId}`, 개인 알림용으로 `user:{userId}` 에도 들어갑니다.
 *
 * 서버가 여러 대여도 동작합니다 — main.ts 에서 Redis 어댑터를 끼워, 다른 서버에 붙은
 * 사람에게도 그대로 전달됩니다. "누가 보고 있는가" 만은 방 참여자 수로 셀 수 없어
 * (그건 자기 프로세스 것만 보입니다) {@link WatchRegistry} 로 따로 셉니다.
 *
 * TODO(푸시 단계): 연결되지 않은 사람에게는 푸시 알림
 */

/** 보는 사람이 살아 있다고 알리는 주기. 폰 쪽 만료(3분)보다 넉넉히 짧아야 합니다 */
const HEARTBEAT_MS = 60_000;
/** 숨김 여부를 다시 확인하기까지의 시간 */
const HIDE_CACHE_MS = 30_000;

@Injectable()
@WebSocketGateway({ cors: { origin: '*' }, path: '/ws' })
export class ChatGateway implements OnGatewayConnection, OnApplicationShutdown {
  private readonly logger = new Logger(ChatGateway.name);

  @WebSocketServer()
  private server!: Server;

  /** 이 서버에서 대상별로 마지막으로 알린 보는 사람 목록 (쉼표로 이은 id). 같은 말을 반복해서 보내지 않기 위한 것 */
  private readonly watchMode = new Map<string, string>();
  private heartbeat: NodeJS.Timeout | null = null;
  /** 보는 사람이 생겼거나 아직 보고 있을 때 (LIVE 요청, location/live.service.ts). 순환 의존을 피하려고 등록 방식 */
  private watchListener: ((targetId: string, on: boolean) => void) | null = null;

  /** 위치 모듈의 LIVE 서비스가 등록합니다 */
  onWatchChange(listener: (targetId: string, on: boolean) => void) {
    this.watchListener = listener;
  }

  /** 지도를 열어 친구 전체를 한 번 새로 받고 싶을 때 (LIVE 서비스가 등록, 12-24 대표 결정) */
  private refreshListener: ((viewerId: string, targetIds: string[]) => void) | null = null;

  onRefreshRequest(listener: (viewerId: string, targetIds: string[]) => void) {
    this.refreshListener = listener;
  }
  /** 숨김 여부를 잠깐 기억해 둡니다. 위치는 1분에 한 번 올라오므로 매번 DB 를 읽을 이유가 없습니다 */
  private readonly hideCache = new Map<string, { hidden: boolean; at: number }>();

  constructor(
    private readonly jwt: JwtService,
    private readonly sessions: SessionService,
    private readonly watchers: WatchRegistry,
    @Inject(MAIN_DB) private readonly db: MainDb,
  ) {
    this.heartbeat = setInterval(() => void this.sendHeartbeat(), HEARTBEAT_MS);
  }

  onApplicationShutdown() {
    if (this.heartbeat) clearInterval(this.heartbeat);
  }

  /**
   * 60초마다 "아직 보고 있다" 를 알립니다.
   *
   * 두 가지를 동시에 해결합니다.
   *   1. 폰은 마지막 신호로부터 3분이 지나면 조회 모드를 끕니다. 오래 보고 있으면 갱신이 필요합니다
   *   2. Redis 장부의 만료 시각을 미뤄, 살아 있는 서버의 기록이 사라지지 않게 합니다
   */
  private async sendHeartbeat() {
    if (!this.server) return;
    const targets = new Set<string>();
    for (const socket of this.server.sockets.sockets.values()) {
      const watching = (socket.data.watching as string[] | undefined) ?? [];
      if (watching.length === 0) continue;
      await this.watchers.touch(watching, watchMember(socket.data.userId as string, socket.id));
      for (const id of watching) targets.add(id);
    }
    for (const id of targets) {
      this.server.to(`user:${id}`).emit('watch-mode', { on: true, viewers: await this.watchers.viewers(id) });
      // 아직 보고 있음 → LIVE 가 끊겼으면 다시 요청 (설계서 10장 7번 연장)
      this.watchListener?.(id, true);
    }
  }

  async handleConnection(client: Socket) {
    const token = (client.handshake.auth?.token as string | undefined) ?? (client.handshake.query.token as string | undefined);
    if (!token) return this.reject(client, 'TOKEN_MISSING');

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token);
    } catch {
      return this.reject(client, 'TOKEN_INVALID');
    }
    if (!payload.sid) return this.reject(client, 'SESSION_REVOKED');
    // 위치 엔진 전용 토큰으로는 실시간 연결(채팅·친구 위치)을 못 엽니다
    if (payload.scope === 'loc') return this.reject(client, 'TOKEN_INVALID');
    try {
      // 기기 1대 로그인: 끊긴 기기는 실시간 연결도 거절
      await this.sessions.assertActive(payload.sub, payload.sid);
    } catch {
      return this.reject(client, 'SESSION_REPLACED');
    }

    client.data.userId = payload.sub;
    await client.join(`user:${payload.sub}`);
    const rows = await this.db.selectFrom('social.group_members').select('group_id').where('user_id', '=', payload.sub).execute();
    const groups = rows.map((r) => r.group_id);
    await Promise.all(groups.map((id) => client.join(`room:${id}`)));
    client.emit('ready', { rooms: groups });
    this.registerWatching(client);
    this.logger.log(`연결: user ${payload.sub} (방 ${groups.length}개)`);
  }

  /**
   * "지금 누구 지도를 보고 있다" (GPS 보고서 2-1 6번, 4-3).
   *
   * 아무도 안 볼 때도 촘촘히 보내면 배터리와 서버를 그냥 버리는 셈입니다.
   * 보는 사람이 생기면 그 사람의 폰에만 "고빈도 모드"를 켜라고 알리고, 아무도 안 보면 되돌립니다.
   */
  private registerWatching(client: Socket) {
    const me = client.data.userId as string;

    client.on('watch', async (payload: unknown) => {
      const targets = await this.friendsAmong(me, toIdList(payload));
      const before = (client.data.watching as string[] | undefined) ?? [];
      // 이번에 빠진 대상은 먼저 정리합니다
      const dropped = before.filter((id) => !targets.includes(id));
      // 이번에 빠진 대상은 먼저 정리합니다
      for (const id of dropped) await client.leave(watchRoom(id));
      for (const id of targets) if (!before.includes(id)) await client.join(watchRoom(id));
      client.data.watching = targets;

      await this.watchers.touch(targets, watchMember(me, client.id));
      await this.watchers.remove(dropped, watchMember(me, client.id));
      for (const id of [...targets, ...dropped]) await this.syncWatchMode(id);
    });

    client.on('unwatch', () => void this.stopWatching(client));

    /**
     * 지도를 열 때 친구 전체 위치를 한 번 새로 받기 (12-24 대표 결정 '자동 1회 갱신 = 전체 내 친구').
     * 머무는 친구는 엔진이 위치를 안 보내므로, 열 때 한 번 깨워야 지금 자리가 나옵니다.
     * 나에게 숨긴 친구·숨김 모드인 친구는 깨우지 않습니다. 실시간 구독(watch)과 달리 한 번 보내고 끝납니다
     */
    client.on('refresh-friends', async (payload: unknown) => {
      const visible = await this.friendsAmong(me, toIdList(payload));
      const targets: string[] = [];
      for (const id of visible) if (!(await this.isHidden(id))) targets.push(id);
      if (targets.length > 0) this.refreshListener?.(me, targets);
    });

    // 연결이 끊기면 socket.io 가 방에서 자동으로 빼지만, 장부 정리와 상대 폰 알림은 우리가 해야 합니다
    client.on('disconnect', () => void this.stopWatching(client));
  }

  private async stopWatching(client: Socket) {
    const watching = (client.data.watching as string[] | undefined) ?? [];
    client.data.watching = [];
    if (watching.length === 0) return;
    for (const id of watching) await client.leave(watchRoom(id));
    await this.watchers.remove(watching, watchMember(client.data.userId as string, client.id));
    for (const id of watching) await this.syncWatchMode(id);
  }

  /** 보는 사람이 있는지 세어 보고, 달라졌으면 그 사람 폰에 알립니다 */
  private async syncWatchMode(targetId: string) {
    const viewers = await this.watchers.viewers(targetId);
    const on = viewers.length > 0;
    // 새로 보기 시작한 사람이 있으면 LIVE 요청 (설계서 10장 4번). 여러 명이 봐도 LIVE 서비스가 한 번만 보냅니다
    this.watchListener?.(targetId, on);
    // 켜짐·꺼짐뿐 아니라 보는 사람이 바뀌어도 알립니다 ('○○님이 보는 중', 20장 Q4)
    const state = viewers.join(',');
    if (this.watchMode.get(targetId) === state) return;
    this.watchMode.set(targetId, state);
    this.server?.to(`user:${targetId}`).emit('watch-mode', { on, viewers });
  }

  /**
   * 볼 수 있는 친구만 남깁니다 — 친구이고, **그 친구가 나에게 위치를 숨기지 않은** 경우.
   * 예전에는 친구인지만 봐서, 나에게 "숨김" 으로 둔 친구도 지켜볼 수 있었습니다 (10-12 자동 시험).
   */
  private async friendsAmong(me: string, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.db
      .selectFrom('social.friendships as f')
      .innerJoin('social.friend_share_settings as theirs', (join) =>
        join.onRef('theirs.owner_id', '=', 'f.friend_id').onRef('theirs.friend_id', '=', 'f.user_id'),
      )
      .select('f.friend_id')
      .where('f.user_id', '=', me)
      .where('f.friend_id', 'in', ids)
      .where('theirs.location_level', '!=', 'hidden')
      .execute();
    return rows.map((r) => r.friend_id);
  }

  /**
   * 보고 있는 사람에게 "이 친구 위치가 바뀌었다" 고만 알립니다. 아무도 안 보면 Redis 갱신만 하고 끝냅니다.
   *
   * **좌표는 보내지 않습니다.** 보는 사람마다 볼 수 있는 정도(정확·흐림)가 달라 한 방에 같은 좌표를
   * 뿌리면 흐림으로 둔 친구의 정확한 위치가 새어 나갔습니다 (10-12 자동 시험). 앱은 이 신호를 받으면
   * 친구 목록을 다시 불러오고, 목록 API 가 사람마다 공유 설정대로 좌표를 맞춰 줍니다.
   *
   * 숨김 모드(WBS 9.5)인 사람은 신호도 보내지 않습니다. 보는 사람이 있을 때만 확인하므로
   * 평소에는 DB 를 읽지 않고, 확인한 결과는 잠깐 기억해 둡니다.
   */
  async emitLocation(userId: string) {
    if (await this.isHidden(userId)) return;
    this.server?.to(watchRoom(userId)).emit('friend-location', { userId });
  }

  /** 그룹에서 나간 사람을 실시간 방에서도 뺍니다. 안 빼면 나간 뒤에도 새 메시지가 계속 갑니다 */
  async leaveRoom(userIds: string[], roomId: string) {
    for (const userId of userIds) {
      const sockets = await this.server?.in(`user:${userId}`).fetchSockets();
      for (const socket of sockets ?? []) socket.leave(`room:${roomId}`);
    }
  }

  /**
   * 지금 위치를 숨기고 있는지. 숨김을 켠 직후 최대 {@link HIDE_CACHE_MS} 동안은
   * 예전 값이 쓰일 수 있어, 그 사이 한두 건이 더 갈 수 있습니다.
   * 친구 목록과 이동 기록은 DB 를 그대로 읽으므로 그쪽은 바로 반영됩니다.
   */
  private async isHidden(userId: string): Promise<boolean> {
    const cached = this.hideCache.get(userId);
    if (cached && cached.at > Date.now() - HIDE_CACHE_MS) return cached.hidden;

    const row = await this.db.selectFrom('member.users').select(['hide_all', 'hide_until']).where('id', '=', userId).executeTakeFirst();
    const hidden = !!row?.hide_all && (!row.hide_until || row.hide_until.getTime() > Date.now());
    this.hideCache.set(userId, { hidden, at: Date.now() });
    return hidden;
  }

  /**
   * 지금 이 사람을 보고 있는 사람이 있는지 (위치 저장 쪽에서 확인).
   * 방 참여자 수로는 셀 수 없습니다 — 그건 이 서버에 붙은 연결만 보입니다.
   */
  async hasWatchers(userId: string): Promise<boolean> {
    return (await this.watchers.count(userId)) > 0;
  }

  /** 새 메시지를 방 참여자에게 전달 */
  emitMessage(message: ChatMessageResponse) {
    const room = `room:${message.roomId}`;
    this.server?.to(room).emit('message', message);
  }

  /** 누가 방을 읽었는지 (1:1 "읽음" 표시, 보완 4.18) */
  emitRead(roomId: string, userId: string, at: string) {
    this.server?.to(`room:${roomId}`).emit('read', { roomId, userId, at });
  }

  /** 친구 목록·요청이 바뀐 사람에게 알림 (요청·수락). 30초 새로고침을 기다리지 않게 (대표 리포트 70) */
  emitFriendsChanged(userIds: string[]) {
    for (const userId of userIds) this.server?.to(`user:${userId}`).emit('friends-changed', {});
  }

  /** 방 목록이 바뀐 사람에게 알림 (초대·나가기) */
  emitRoomsChanged(userIds: string[]) {
    for (const userId of userIds) this.server?.to(`user:${userId}`).emit('rooms-changed', {});
  }

  /**
   * 이상징후 알림을 친구에게 전달 (docs/anomaly-alerts.md).
   * 앱이 켜져 있을 때만 닿습니다. 꺼져 있을 때는 푸시가 필요합니다 (6단계).
   */
  /** SOS 를 받을 사람에게 즉시 전달. 앱이 켜져 있으면 푸시보다 먼저 닿습니다 */
  emitSos(userIds: string[], payload: unknown) {
    for (const userId of userIds) this.server?.to(`user:${userId}`).emit('sos', payload);
  }

  /** 안심장소 진입·이탈을 지정된 친구에게 (WBS 9.4) */
  emitGeofence(userIds: string[], payload: unknown) {
    for (const userId of userIds) this.server?.to(`user:${userId}`).emit('geofence', payload);
  }

  /** 과속 경고 (WBS 8.1). 운전 중이라 앱이 켜져 있어 실시간이 먼저 닿습니다 */
  emitSpeeding(userIds: string[], payload: unknown) {
    for (const userId of userIds) this.server?.to(`user:${userId}`).emit('speeding', payload);
  }

  /** 위험지역 진입 (WBS 9.6). 지금 그곳에 있는 본인에게 */
  emitDangerZone(userIds: string[], payload: unknown) {
    for (const userId of userIds) this.server?.to(`user:${userId}`).emit('danger-zone', payload);
  }

  emitAnomaly(userIds: string[], payload: unknown) {
    for (const userId of userIds) this.server?.to(`user:${userId}`).emit('anomaly', payload);
  }

  /** 초대된 사람을 방에 즉시 넣어 줍니다 */
  async joinRoom(userIds: string[], roomId: string) {
    for (const userId of userIds) {
      const sockets = await this.server?.in(`user:${userId}`).fetchSockets();
      for (const socket of sockets ?? []) await socket.join(`room:${roomId}`);
    }
  }

  private reject(client: Socket, code: string) {
    client.emit('auth-error', { code });
    client.disconnect(true);
  }
}

/** 실시간 연결은 그룹·채팅 어디서나 쓰므로 별도 모듈로 둡니다 (순환 의존 방지) */
@Module({ providers: [ChatGateway, WatchRegistry], exports: [ChatGateway] })
export class RealtimeModule {}

/** 이 사람의 위치를 보고 있는 사람들이 모이는 방 */
const watchRoom = (userId: string) => `watch:${userId}`;

/** 앱이 보낸 목록에서 UUID 만 골라냅니다 (최대 100명) */
function toIdList(payload: unknown): string[] {
  const raw = (payload as { userIds?: unknown } | undefined)?.userIds;
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === 'string' && UUID_RE.test(v)).slice(0, 100);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
