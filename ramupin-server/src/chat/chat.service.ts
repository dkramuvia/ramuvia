import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';

import { appError } from '../common/app-error.js';
import { isBlockedBetween } from '../common/blocks.js';
import { MAIN_DB, type MainDb } from '../database/main-database.module.js';
import type { SharedPlace } from '../database/main.schema.js';
import { GroupsService } from '../groups/groups.service.js';
import { StorageService } from '../media/storage.service.js';

const placeSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  address: z.string().max(200),
  placeName: z.string().max(100).optional(),
});

export const sendMessageBody = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().min(1).max(1000) }),
  /** 사진 (보완 4.18). 갤러리와 같은 방식으로 먼저 올린 뒤 그 id. 위치 포함을 골랐을 때만 place */
  z.object({ type: z.literal('photo'), assetId: z.uuid(), place: placeSchema.nullish() }),
  z.object({ type: z.literal('location'), place: placeSchema }),
]);

export type SendMessageInput = z.infer<typeof sendMessageBody>;

/** 앱 src/types/models.ts 의 ChatMessage */
export interface ChatMessageResponse {
  id: string;
  roomId: string;
  senderId: string | null;
  type: 'text' | 'location' | 'system' | 'photo';
  text?: string;
  place?: SharedPlace;
  /** 사진 메시지. 파일이 지워졌으면 uri 가 빈 문자열 */
  photo?: { uri: string; width: number | null; height: number | null };
  createdAt: string;
}

/** 앱 src/types/models.ts 의 ChatRoom */
export interface ChatRoomResponse {
  id: string;
  name: string;
  memberCount: number;
  lastMessage?: string;
  updatedAt: string;
  unreadCount: number;
  /** 1:1 방 (설정 화면이 그룹과 다름) */
  isDirect: boolean;
}

const PAGE_SIZE = 50;

/**
 * 채팅 (WBS 7.5, 7.6).
 * 저장은 서버, 전달은 WebSocket(ChatGateway). 기기에도 따로 보관해서 방이 삭제돼도 남습니다.
 */
@Injectable()
export class ChatService {
  constructor(
    @Inject(MAIN_DB) private readonly db: MainDb,
    private readonly groups: GroupsService,
    private readonly storage: StorageService,
  ) {}

  /** 채팅방 목록 (마지막 메시지와 안 읽은 수) */
  async rooms(me: string): Promise<ChatRoomResponse[]> {
    const rows = await this.db
      .selectFrom('social.group_members as gm')
      .innerJoin('social.groups as g', 'g.id', 'gm.group_id')
      .select((eb) => [
        'g.id',
        'g.name',
        'g.is_direct',
        'g.updated_at',
        'gm.last_read_at',
        eb
          .selectFrom('social.group_members as m')
          .select((e) => e.fn.countAll<string>().as('c'))
          .whereRef('m.group_id', '=', 'g.id')
          .as('member_count'),
        eb
          .selectFrom('chat.messages as msg')
          .select('msg.text')
          .whereRef('msg.room_id', '=', 'g.id')
          // 다시 들어온 방의 미리보기에 나가기 전 대화가 보이지 않게 (12-15 대표 피그마, messages() 와 같은 기준)
          .whereRef('msg.created_at', '>=', 'gm.joined_at')
          // 미리보기는 사람이 보낸 마지막 메시지. "들어왔습니다" 같은 안내는 대화가 없을 때만 (대표 리포트 39)
          .orderBy(sql`msg.sender_id is null`)
          .orderBy('msg.created_at', 'desc')
          .limit(1)
          .as('last_text'),
        eb
          .selectFrom('chat.messages as msg2')
          .select('msg2.type')
          .whereRef('msg2.room_id', '=', 'g.id')
          .whereRef('msg2.created_at', '>=', 'gm.joined_at')
          .orderBy(sql`msg2.sender_id is null`)
          .orderBy('msg2.created_at', 'desc')
          .limit(1)
          .as('last_type'),
        eb
          .selectFrom('chat.messages as unread')
          .select((e) => e.fn.countAll<string>().as('c'))
          .whereRef('unread.room_id', '=', 'g.id')
          .whereRef('unread.created_at', '>', 'gm.last_read_at')
          .where('unread.sender_id', 'is not', null)
          .as('unread_count'),
        eb
          .selectFrom('social.group_members as other')
          .innerJoin('member.users as ou', 'ou.id', 'other.user_id')
          .select('ou.nickname')
          .whereRef('other.group_id', '=', 'g.id')
          .where('other.user_id', '!=', me)
          .limit(1)
          .as('other_nickname'),
      ])
      .where('gm.user_id', '=', me)
      .orderBy('g.updated_at', 'desc')
      .execute();

    return rows.map((row) => ({
      id: row.id,
      name: row.is_direct ? (row.other_nickname ?? '') : row.name,
      memberCount: Number(row.member_count ?? 0),
      lastMessage: row.last_type === 'location' ? '위치를 공유했어요.' : row.last_type === 'photo' ? '사진을 보냈어요.' : (row.last_text ?? undefined),
      updatedAt: new Date(row.updated_at).toISOString(),
      unreadCount: Number(row.unread_count ?? 0),
      isDirect: row.is_direct,
    }));
  }

  /**
   * 지난 대화 (오래된 것 → 최신 순). before 를 주면 그보다 이전 메시지.
   *
   * DB 시각은 마이크로초인데 응답(createdAt)은 밀리초라, 앱이 받은 가장 오래된 시각을 before 로 보내면
   * 같은 밀리초에 있던 더 오래된 메시지가 빠졌습니다 (10-12 자동 시험).
   * 그래서 한 페이지는 50개를 채운 뒤 **마지막 밀리초를 끝까지** 담습니다 (몇 개 넘을 수 있음).
   * 그러면 다음 페이지는 그 밀리초보다 이전만 보면 되므로 before 그대로 빠짐·중복 없이 이어집니다.
   *
   * **내가 이 방에 들어온 뒤의 메시지만** 줍니다 (12-15 대표 피그마).
   * 1:1 방은 나갔다가 다시 대화하면 같은 방에 다시 넣는데(GroupsService.rejoinDirect), 예전에는 나가기 전 대화와
   * '나갔습니다 / 다시 들어왔습니다' 가 그대로 이어져 보였습니다. 나가기는 "대화 내용이 지워져요" 라고 안내하므로
   * 다시 들어오면 새 방처럼 시작합니다. 나가면 멤버 줄이 지워지고 다시 들어올 때 새로 생기므로 joined_at 이 그 시각입니다.
   * 들어오며 남긴 안내 메시지는 같은 트랜잭션(같은 now())이라 >= 로 함께 보입니다.
   */
  async messages(me: string, roomId: string, before?: string): Promise<ChatMessageResponse[]> {
    await this.groups.assertMember(roomId, me);
    const joinedAt = await this.joinedAt(me, roomId);
    const beforeAt = before ? new Date(before) : undefined;
    const page = this.db
      .selectFrom('chat.messages')
      .select('created_at')
      .where('room_id', '=', roomId)
      .$if(!!joinedAt, (qb) => qb.where('created_at', '>=', joinedAt!))
      .$if(!!beforeAt, (qb) => qb.where('created_at', '<', beforeAt!))
      .orderBy('created_at', 'desc')
      .limit(PAGE_SIZE)
      .as('page');
    const rows = await this.db
      .selectFrom('chat.messages')
      .select(['id', 'room_id', 'sender_id', 'type', 'text', 'place', 'asset_id', 'created_at'])
      .where('room_id', '=', roomId)
      .$if(!!joinedAt, (qb) => qb.where('created_at', '>=', joinedAt!))
      .$if(!!beforeAt, (qb) => qb.where('created_at', '<', beforeAt!))
      // 페이지에서 가장 오래된 메시지의 밀리초 시작부터 (같은 밀리초 메시지를 다 담기 위해)
      .where('created_at', '>=', (eb) => eb.selectFrom(page).select(sql<Date>`date_trunc('milliseconds', min(page.created_at))`.as('floor')))
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
    return this.withPhotos(rows.reverse());
  }

  /** 내가 이 방에 들어온 시각 (나갔다가 다시 들어왔으면 다시 들어온 시각) */
  private async joinedAt(me: string, roomId: string): Promise<Date | undefined> {
    const row = await this.db
      .selectFrom('social.group_members')
      .select('joined_at')
      .where('group_id', '=', roomId)
      .where('user_id', '=', me)
      .executeTakeFirst();
    return row ? new Date(row.joined_at) : undefined;
  }

  async send(me: string, roomId: string, input: SendMessageInput): Promise<ChatMessageResponse> {
    await this.groups.assertMember(roomId, me);
    await this.assertNotBlocked(me, roomId);
    if (input.type === 'photo') await this.claimPhoto(me, input.assetId);
    const row = await this.db.transaction().execute(async (trx) => {
      const inserted = await trx
        .insertInto('chat.messages')
        .values({
          room_id: roomId,
          sender_id: me,
          type: input.type,
          text: input.type === 'text' ? input.text : null,
          place: input.type === 'location' ? JSON.stringify(input.place) : input.type === 'photo' && input.place ? JSON.stringify(input.place) : null,
          asset_id: input.type === 'photo' ? input.assetId : null,
        })
        .returning(['id', 'room_id', 'sender_id', 'type', 'text', 'place', 'asset_id', 'created_at'])
        .executeTakeFirstOrThrow();
      await trx.updateTable('social.groups').set({ updated_at: new Date() }).where('id', '=', roomId).execute();
      // 보낸 사람은 읽은 것으로
      await trx
        .updateTable('social.group_members')
        .set({ last_read_at: new Date() })
        .where('group_id', '=', roomId)
        .where('user_id', '=', me)
        .execute();
      return inserted;
    });
    return (await this.withPhotos([row]))[0];
  }

  /**
   * 사진 메시지에 붙일 파일이 내 것이고 실제로 올라왔는지 확인합니다 (갤러리 게시물과 같은 규칙).
   * 앱이 "다 올렸다"고 해도 믿지 않고 저장소에 직접 물어보고, 실제 크기로 고쳐 둡니다 (용량 계산).
   */
  private async claimPhoto(me: string, assetId: string) {
    const asset = await this.db
      .selectFrom('media.assets')
      .select(['object_key', 'kind', 'uploaded_at'])
      .where('id', '=', assetId)
      .where('owner_id', '=', me)
      .executeTakeFirst();
    if (!asset || asset.kind !== 'image') throw appError(HttpStatus.BAD_REQUEST, 'ASSET_MISSING', '올라가지 않은 사진입니다');
    if (asset.uploaded_at) return;
    const real = await this.storage.verifyUpload(asset.object_key);
    if (!real) throw appError(HttpStatus.BAD_REQUEST, 'ASSET_MISSING', '올라가지 않은 사진입니다');
    await this.db.updateTable('media.assets').set({ uploaded_at: new Date(), bytes: real.bytes }).where('id', '=', assetId).execute();
  }

  /** 메시지에 사진 주소를 붙입니다. 주소는 잠깐만 쓰는 서명 주소라 읽을 때마다 새로 만듭니다 */
  private async withPhotos(rows: MessageRow[]): Promise<ChatMessageResponse[]> {
    const ids = [...new Set(rows.map((r) => r.asset_id).filter((id): id is string => !!id))];
    const assets = ids.length
      ? await this.db.selectFrom('media.assets').select(['id', 'object_key', 'width', 'height']).where('id', 'in', ids).execute()
      : [];
    const urls = new Map(
      await Promise.all(assets.map(async (a) => [a.id, { uri: (await this.storage.viewUrl(a.object_key)) ?? '', width: a.width, height: a.height }] as const)),
    );
    return rows.map((row) => {
      const message = toMessage(row);
      if (row.type === 'photo') message.photo = (row.asset_id && urls.get(row.asset_id)) || { uri: '', width: null, height: null };
      return message;
    });
  }

  /** 1:1 읽음 표시용: 방 사람들이 어디까지 읽었는지 (보완 4.18, 상대가 방을 연 시점 기준) */
  async readState(me: string, roomId: string) {
    await this.groups.assertMember(roomId, me);
    const rows = await this.db
      .selectFrom('social.group_members')
      .select(['user_id', 'last_read_at'])
      .where('group_id', '=', roomId)
      .where('user_id', '!=', me)
      .execute();
    return rows.map((r) => ({ userId: r.user_id, lastReadAt: r.last_read_at ? new Date(r.last_read_at).toISOString() : null }));
  }

  /**
   * 1:1 대화방에서 차단한 사이면 보내지 않습니다 (보완 4.11: 차단 즉시 대화 중단).
   * 그룹방은 여러 사람이 함께 쓰므로 막지 않습니다.
   */
  private async assertNotBlocked(me: string, roomId: string) {
    const other = await this.db
      .selectFrom('social.groups as g')
      .innerJoin('social.group_members as m', 'm.group_id', 'g.id')
      .select('m.user_id')
      .where('g.id', '=', roomId)
      .where('g.is_direct', '=', true)
      .where('m.user_id', '!=', me)
      .executeTakeFirst();
    if (other && (await isBlockedBetween(this.db, me, other.user_id))) {
      throw appError(HttpStatus.FORBIDDEN, 'BLOCKED', '대화할 수 없는 상대예요');
    }
  }

  async markRead(me: string, roomId: string) {
    await this.groups.assertMember(roomId, me);
    await this.db
      .updateTable('social.group_members')
      .set({ last_read_at: new Date() })
      .where('group_id', '=', roomId)
      .where('user_id', '=', me)
      .execute();
  }

  /** 방 삭제는 서버 대화만 지웁니다 (기기 보관함은 그대로, WBS 7.6) */
  async clearRoomMessages(me: string, roomId: string) {
    const group = await this.groups.assertMember(roomId, me);
    if (group.owner_id !== me) throw appError(HttpStatus.FORBIDDEN, 'NOT_GROUP_OWNER', '방장만 대화를 지울 수 있습니다');
    await this.db.deleteFrom('chat.messages').where('room_id', '=', roomId).execute();
  }
}

type MessageRow = {
  id: string;
  room_id: string;
  sender_id: string | null;
  type: 'text' | 'location' | 'system' | 'photo';
  text: string | null;
  place: SharedPlace | null;
  asset_id: string | null;
  created_at: Date;
};

function toMessage(row: MessageRow): ChatMessageResponse {
  return {
    id: row.id,
    roomId: row.room_id,
    senderId: row.sender_id,
    type: row.type,
    ...(row.text ? { text: row.text } : {}),
    ...(row.place ? { place: row.place } : {}),
    createdAt: new Date(row.created_at).toISOString(),
  };
}
