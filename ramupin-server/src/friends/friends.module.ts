import { RealtimeModule } from '../chat/chat.gateway.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Injectable,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';

import { AuthGuard, CurrentUser, type AuthUser } from '../auth/auth.guard.js';
import { appError, parseInput } from '../common/app-error.js';
import { FriendRequestsService } from './friend-requests.service.js';
import { ContactsService, MAX_NUMBERS } from './contacts.service.js';
import { NearbyService } from './nearby.service.js';
import { PushModule } from '../push/push.module.js';
import { QrTokenService } from './qr-token.service.js';
import { summaryWithRelation } from '../users/relation.js';
import { BlocksService, reportBody } from './blocks.service.js';
import { ShareSettingsService, shareSettingBody } from './share-settings.service.js';
import { MAIN_DB, type MainDb } from '../database/main-database.module.js';
import type { ShareLevel } from '../database/main.schema.js';
import { LocationModule } from '../location/location.module.js';
import { LocationService, type CurrentLocation, type LastContact } from '../location/location.service.js';
import { LiveService } from '../location/live.service.js';
import { staleThresholdSec } from '../location/engine-params.js';

/** 앱 src/types/models.ts 의 Friend 와 같은 모양 */
interface FriendResponse {
  id: string;
  publicId: string;
  nickname: string;
  avatarUrl: string | null;
  /** 내가 이 친구에게 공유하는 수준 */
  myShareLevel: ShareLevel;
  /** 이 친구가 나에게 공유하는 수준. 안심존 알림 대상에서 흐림·비공개 친구를 고를 수 없게 (보완 4.17) */
  theirShareLevel: ShareLevel;
  isOnline: boolean;
  batteryLevel?: number;
  speedKmh?: number;
  /** 언제부터 한자리에 있는지. 지도 마커의 "같은 자리에서 N분" (2026-09-28 디자인) */
  stayedSince?: string;
  /** 친구 폰이 마지막에 '이동 중' 이라고 판단했는지. 상태 공개를 끈 친구는 안 줍니다 */
  moving?: boolean;
  location?: { latitude: number; longitude: number; updatedAt: string; accuracy?: number };
  /**
   * 위치수집 설계서 v1.0 11장 (12-09): 마지막 연락(위치 또는 생존 신호)과 그에 따른 상태.
   *   ok · stale(갱신 지연, 생존 주기 × 2 넘음) · no_contact(연락 확인 필요) · low_battery · sharing_off
   *   · no_response(푸시를 보냈는데 60초 안에 답이 없음, 12-15 대표 결정)
   * '새 데이터가 없다'는 이유로 머무는 중으로 바꾸지 않습니다 — moving 은 마지막으로 받은 판단 그대로입니다
   */
  lastContactAt?: string;
  contactState?: 'ok' | 'stale' | 'no_contact' | 'low_battery' | 'sharing_off' | 'no_response';
  /** 응답없음이 된 시각 (contactState 가 no_response 일 때) */
  noResponseSince?: string;
  /** 권한이 '항상 허용'이 아니거나 정확한 위치가 꺼져 있음 → 친구에게는 '정확도 낮음' (11장) */
  lowAccuracy?: boolean;
  /** 이동 수단 (WALKING·RUNNING·CYCLING·VEHICLE). '이동 중 · 걷기' */
  motionState?: string;
  /** 진행 방향(도). 지도 예측 이동에 씁니다 (13장) */
  heading?: number;
  /** 지금 실시간(LIVE)으로 보내는 중 (13장 '실시간' 배지) */
  live?: boolean;
}

// 흐림 위치: 소수점 둘째 자리(약 1km)로 반올림 — TODO(정책): 흐림 반경을 정책값으로
const blur = (v: number) => Math.round(v * 100) / 100;
const ONLINE_WINDOW_MS = 5 * 60_000;

@Injectable()
class FriendsService {
  constructor(
    @Inject(MAIN_DB) private readonly db: MainDb,
    private readonly location: LocationService,
    private readonly live: LiveService,
  ) {}

  /**
   * 친구 삭제. 양쪽 모두에서 지웁니다 (한쪽만 친구인 상태는 없습니다).
   *
   * 서로에게 걸어 둔 것도 함께 지웁니다 — 남겨 두면 친구가 아닌 사람에게 SOS·안심존 알림이 가거나
   * 예약 메시지가 발송됩니다: 공유 설정, 친구별 알림 설정, SOS 받을 사람, 안심존 알림 받을 사람,
   * 아직 안 보낸 예약 메시지. 대화방과 지난 기록은 그대로 둡니다.
   *
   * 예전에는 앱의 [친구 삭제]가 화면에서만 숨기고 서버에는 아무것도 보내지 않아, 다시 열면 친구가
   * 돌아와 있었습니다 (10-15 실서버 시험)
   */
  async remove(me: string, friendId: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const pair = (a: string, b: string) => (eb: any) =>
        eb.or([eb.and([eb(a, '=', me), eb(b, '=', friendId)]), eb.and([eb(a, '=', friendId), eb(b, '=', me)])]);
      const removed = await trx.deleteFrom('social.friendships').where(pair('user_id', 'friend_id')).executeTakeFirst();
      if (Number(removed.numDeletedRows) === 0) throw appError(HttpStatus.NOT_FOUND, 'NOT_FRIENDS', '친구가 아닙니다');

      await trx.deleteFrom('social.friend_share_settings').where(pair('owner_id', 'friend_id')).execute();
      await trx.deleteFrom('social.friend_alert_settings').where(pair('owner_id', 'friend_id')).execute();
      await trx.deleteFrom('member.sos_recipients').where('kind', '=', 'friend').where(pair('user_id', 'target_id')).execute();
      await trx
        .deleteFrom('member.safe_zone_recipients')
        .where((eb) =>
          eb.or([
            eb.and([eb('friend_id', '=', friendId), eb('zone_id', 'in', eb.selectFrom('member.safe_zones').select('id').where('user_id', '=', me))]),
            eb.and([eb('friend_id', '=', me), eb('zone_id', 'in', eb.selectFrom('member.safe_zones').select('id').where('user_id', '=', friendId))]),
          ]),
        )
        .execute();
      await trx.deleteFrom('member.scheduled_messages').where('sent_at', 'is', null).where(pair('user_id', 'target_id')).execute();
    });
  }

  /**
   * 지금 내 위치를 보고 있는 친구 (보완 4.12 위치 공유 중 알림).
   * 내가 "비공개" 가 아닌 수준으로 공유 중인 친구만. 공유 시작 = 친구가 된 날.
   */
  async sharingOverview(me: string) {
    const rows = await this.db
      .selectFrom('social.friend_share_settings as s')
      .innerJoin('social.friendships as f', (join) => join.onRef('f.user_id', '=', 's.owner_id').onRef('f.friend_id', '=', 's.friend_id'))
      .innerJoin('member.users as u', 'u.id', 's.friend_id')
      .select(['u.id', 'u.nickname', 'u.avatar_url', 's.location_level', 'f.created_at'])
      .where('s.owner_id', '=', me)
      .where('s.location_level', '!=', 'hidden')
      .where('u.status', '=', 'active')
      .orderBy('f.created_at', 'desc')
      .execute();
    const stats = await this.location.viewStats(
      me,
      rows.map((r) => r.id),
    );
    return rows.map((r) => {
      const s = stats.get(r.id);
      return {
        id: r.id,
        nickname: r.nickname,
        avatarUrl: r.avatar_url,
        level: r.location_level,
        sharingSince: new Date(r.created_at).toISOString(),
        lastViewedAt: s?.lastViewedAt?.toISOString() ?? null,
        viewsToday: s?.viewsToday ?? 0,
        unusual: s?.unusual ?? false,
      };
    });
  }

  async list(me: string): Promise<FriendResponse[]> {
    // 1) 본 DB: 친구 목록 + 양방향 공유 설정 (위치 DB 와 JOIN 하지 않음)
    const rows = await this.db
      .selectFrom('social.friendships as f')
      .innerJoin('member.users as u', 'u.id', 'f.friend_id')
      .leftJoin('social.friend_share_settings as mine', (join) =>
        join.onRef('mine.owner_id', '=', 'f.user_id').onRef('mine.friend_id', '=', 'f.friend_id'),
      )
      .leftJoin('social.friend_share_settings as theirs', (join) =>
        join.onRef('theirs.owner_id', '=', 'f.friend_id').onRef('theirs.friend_id', '=', 'f.user_id'),
      )
      .select([
        'u.id',
        'u.public_id',
        'u.nickname',
        'u.avatar_url',
        'u.hide_all',
        'u.hide_until',
        'mine.location_level as my_level',
        'theirs.location_level as their_level',
        'theirs.show_status as their_show_status',
        'theirs.share_battery as their_share_battery',
      ])
      .where('f.user_id', '=', me)
      .where('u.status', '=', 'active')
      .orderBy('u.nickname')
      .execute();

    // 2) 위치 모듈에 "나에게 위치를 공개한 친구"의 현재 위치만 요청.
    //    숨김 모드를 켠 친구는 아예 묻지 않습니다 (WBS 9.5) — 안 묻는 것이 확실합니다
    const now = Date.now();
    const hiding = (r: { hide_all: boolean; hide_until: Date | null }) => r.hide_all && (!r.hide_until || r.hide_until.getTime() > now);
    const visibleIds = rows.filter((r) => r.their_level && r.their_level !== 'hidden' && !hiding(r)).map((r) => r.id);
    const current = await this.location.getCurrent(visibleIds);
    // 마커에 "같은 자리에서 1시간 40분" 을 띄우려면 언제부터 거기 있었는지가 필요합니다
    const stayedSince = await this.location.getStayedSince([...current.keys()]);
    await this.location.logAccess([...current.keys()], me, 'friend_list');
    // 설계서 11장: 마지막 연락·LIVE 여부·등급별 기준
    const contacts = await this.location.getContacts(visibleIds);
    const liveNow = await this.live.liveSet(visibleIds);
    const noResponse = await this.live.noResponseSince(visibleIds, now);
    const thresholds = new Map<string, { staleMs: number; noContactMs: number }>();
    for (const id of visibleIds) {
      const params = await this.location.engineParamsFor(id);
      thresholds.set(id, { staleMs: staleThresholdSec(params) * 1000, noContactMs: params.noContactSec * 1000 });
    }

    // 3) 앱에서 합치기
    return rows.map((r) => {
      const loc: CurrentLocation | undefined = current.get(r.id);
      const theirLevel = (r.their_level ?? 'hidden') as ShareLevel;
      const friend: FriendResponse = {
        id: r.id,
        publicId: r.public_id,
        nickname: r.nickname,
        avatarUrl: r.avatar_url,
        myShareLevel: (r.my_level ?? 'hidden') as ShareLevel,
        theirShareLevel: theirLevel,
        isOnline: !!(r.their_show_status && loc && Date.now() - new Date(loc.measuredAt).getTime() < ONLINE_WINDOW_MS),
      };
      const contact = contacts.get(r.id);
      const status = r.their_show_status ? contactStatus(loc, contact, thresholds.get(r.id), now, noResponse.get(r.id)) : null;
      // 공유를 끈 사람도 마지막 위치는 보여 줍니다 (설계서 20장 Q3, 12-10 대표 결정 '마지막 위치 표시').
      // 배지는 '위치 공유 꺼짐' 이고, 온라인으로 치지 않습니다
      if (status) {
        Object.assign(friend, status);
        // 새 엔진은 머무는 동안 위치를 보내지 않으므로, 연락이 살아 있으면 온라인입니다
        if (status.contactState === 'ok' || status.contactState === 'low_battery') friend.isOnline = true;
      }
      if (loc) {
        const exact = theirLevel === 'exact';
        friend.location = {
          latitude: exact ? loc.latitude : blur(loc.latitude),
          longitude: exact ? loc.longitude : blur(loc.longitude),
          updatedAt: loc.measuredAt,
          // 오차 원 (설계서 13장). 흐림으로 공유하면 주지 않습니다
          ...(exact && loc.accuracy != null ? { accuracy: Math.round(loc.accuracy) } : {}),
        };
        if (exact && r.their_show_status && loc.heading != null) friend.heading = Math.round(loc.heading);
        if (r.their_show_status && loc.motionState) friend.motionState = loc.motionState;
        if (liveNow.has(r.id) && exact) friend.live = true;
        if (exact && loc.speed != null) friend.speedKmh = Math.round(loc.speed * 3.6);
        // 배터리는 마지막 연락(위치·생존 신호 중 나중 것) 값. 새 엔진은 머무는 동안 생존 신호로만 배터리를 보냅니다
        const battery = contact?.battery ?? loc.battery;
        if (r.their_share_battery && battery != null) friend.batteryLevel = battery;
        // 상태 공개를 끈 친구는 머문 시간도 보이지 않아야 합니다 (그 자체가 상태입니다)
        const since = r.their_show_status ? stayedSince.get(r.id) : undefined;
        if (since) friend.stayedSince = since.toISOString();
        if (r.their_show_status && loc.moving != null) friend.moving = loc.moving;
      }
      return friend;
    });
  }
}

/**
 * 마지막 연락으로 보는 상태 (설계서 11장). 상태 공개를 켠 친구에게만 줍니다.
 * 위치 점과 생존 신호 중 나중 것을 '마지막 연락' 으로 봅니다
 */
export function contactStatus(
  loc: CurrentLocation | undefined,
  contact: LastContact | undefined,
  threshold: { staleMs: number; noContactMs: number } | undefined,
  now: number,
  noResponseSince?: Date,
): Pick<FriendResponse, 'lastContactAt' | 'contactState' | 'lowAccuracy' | 'noResponseSince'> | null {
  const times = [contact?.at, loc?.measuredAt].filter((v): v is string => !!v).map((v) => Date.parse(v));
  if (times.length === 0 || !threshold) return null;
  const last = Math.max(...times);
  const out: Pick<FriendResponse, 'lastContactAt' | 'contactState' | 'lowAccuracy' | 'noResponseSince'> = { lastContactAt: new Date(last).toISOString() };
  const permission = contact?.permission;
  if (permission && ((permission.location && permission.location !== 'always') || permission.precise === false)) out.lowAccuracy = true;
  // 공유 끔은 그 뒤에 다른 연락이 없을 때만 (다시 켜면 위치가 옵니다)
  if (contact?.eventType === 'SHARING_OFF' && (!loc || Date.parse(contact.at) >= Date.parse(loc.measuredAt))) {
    return { ...out, contactState: 'sharing_off' };
  }
  const elapsed = now - last;
  if (elapsed > threshold.noContactMs) out.contactState = 'no_contact';
  else if (noResponseSince && noResponseSince.getTime() > last) {
    out.contactState = 'no_response';
    out.noResponseSince = noResponseSince.toISOString();
  }
  else if (elapsed > threshold.staleMs) out.contactState = 'stale';
  else if (contact?.eventType === 'LOW_BATTERY') out.contactState = 'low_battery';
  else out.contactState = 'ok';
  return out;
}

// 상대를 가리키는 방법은 둘 중 하나입니다: 8자리 ID 로 찾은 사용자 ID, 또는 QR 토큰
const sendRequestBody = z
  .object({
    userId: z.uuid().optional(),
    /** QR 로 추가할 때. 요청이 만들어지면 그 토큰은 바로 버립니다 (일회용) */
    qrToken: z.string().min(10).max(100).optional(),
    message: z.string().max(100).nullish(),
  })
  .refine((v) => !!v.userId || !!v.qrToken, { message: 'userId 또는 qrToken 이 필요합니다' });
const acceptBody = z.object({
  locationLevel: z.enum(['exact', 'blurred', 'hidden']).optional(),
  shareRoute: z.boolean().optional(),
  shareBattery: z.boolean().optional(),
});

const qrQuery = z.object({ token: z.string().min(10).max(100) });
/** 근처 찾기에 나를 드러낼지 (WBS 12.9) */
const discoverableBody = z.object({ discoverable: z.boolean() });
/**
 * 주소록 번호 목록.
 *
 * 번호는 **서버가 해시로 바꾼 뒤 즉시 버립니다** (저장·로그 없음, contacts.service.ts 설명).
 * 한 번에 받는 개수를 막아 주소록을 통째로 퍼 가는 것을 어렵게 합니다.
 */
const contactsBody = z.object({
  phoneNumbers: z.array(z.string().min(9).max(20)).max(MAX_NUMBERS),
});

// 친구별 맞춤 알림 (피그마 2026-09-28). 안 보낸 항목은 그대로 둡니다
const alertSettingsBody = z.object({
  battery: z.boolean().optional(),
  safeZone: z.boolean().optional(),
  speeding: z.boolean().optional(),
  nearby: z.boolean().optional(),
});

/** 설정한 적이 없는 친구의 기본값. 안전에 관한 것은 켜 두고, 자주 울리는 것은 꺼 둡니다 */
const ALERT_DEFAULTS = { battery: true, safeZone: true, speeding: false, nearby: false };

@Controller('friends')
@UseGuards(AuthGuard)
class FriendsController {
  constructor(
    @Inject(MAIN_DB) private readonly db: MainDb,
    private readonly friends: FriendsService,
    private readonly requests: FriendRequestsService,
    private readonly qr: QrTokenService,
    private readonly shareSettings: ShareSettingsService,
    private readonly nearby: NearbyService,
    private readonly contacts: ContactsService,
  ) {}

  /**
   * 주소록 번호로 라무핀 사용자 찾기 (WBS 12.9).
   * 번호는 조회에만 쓰고 저장하지 않습니다.
   */
  @Post('contacts/match')
  matchContacts(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.contacts.match(user.id, parseInput(contactsBody, body).phoneNumbers);
  }

  /** 주소록으로 나를 찾을 수 있게 할지 (기본 켜짐) */
  @Get('contacts/discoverable')
  getPhoneDiscoverable(@CurrentUser() user: AuthUser) {
    return this.contacts.getDiscoverable(user.id);
  }

  @Put('contacts/discoverable')
  setPhoneDiscoverable(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.contacts.setDiscoverable(user.id, parseInput(discoverableBody, body).discoverable);
  }

  /**
   * 근처에 있는 라무핀 사용자 (WBS 12.9).
   *
   * **서로 동의한 사람끼리만 보입니다.** 내가 꺼 두었으면 빈 목록입니다.
   * 좌표는 주지 않고 "근처에 있다" 까지만 알려 줍니다.
   */
  @Get('nearby')
  listNearby(@CurrentUser() user: AuthUser) {
    return this.nearby.list(user.id);
  }

  /** 근처 찾기에 내가 나타날지 (기본 꺼짐) */
  @Get('nearby/discoverable')
  getDiscoverable(@CurrentUser() user: AuthUser) {
    return this.nearby.getDiscoverable(user.id);
  }

  @Put('nearby/discoverable')
  setDiscoverable(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.nearby.setDiscoverable(user.id, parseInput(discoverableBody, body).discoverable);
  }

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.friends.list(user.id);
  }

  /** 지금 내 위치를 보고 있는 친구와 확인 횟수 (보완 4.12) */
  @Get('sharing-overview')
  sharingOverview(@CurrentUser() user: AuthUser) {
    return this.friends.sharingOverview(user.id);
  }

  /** 친구 삭제 (설정 > 친구 관리) */
  @Delete(':friendId')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('friendId', ParseUUIDPipe) friendId: string) {
    await this.friends.remove(user.id, friendId);
  }

  @Get('requests')
  listRequests(@CurrentUser() user: AuthUser) {
    return this.requests.listPending(user.id);
  }

  @Get('requests/:requestId')
  getRequest(@CurrentUser() user: AuthUser, @Param('requestId', ParseUUIDPipe) requestId: string) {
    return this.requests.get(user.id, requestId);
  }

  /** 친구 요청 보내기 → { requestId, status: 'pending' | 'accepted' } (상대가 먼저 요청했으면 바로 친구) */
  @Post('requests')
  async sendRequest(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const { userId, qrToken, message } = parseInput(sendRequestBody, body);
    const targetId = qrToken ? await this.qr.resolve(qrToken) : userId!;
    const result = await this.requests.send(user.id, targetId, message);
    // 요청이 만들어진 뒤에 버립니다. 거절당하는 요청에 토큰을 써 버리면 다시 보여 달라고 해야 합니다
    if (qrToken) await this.qr.consume(qrToken);
    return result;
  }

  /**
   * 이 친구의 어떤 소식을 받을지 (피그마 2026-09-28 "친구별 맞춤 알림 설정").
   *
   * 지금까지 알림은 전체 켜기/끄기뿐이라, 친구가 여러 명이면 "어머니 것만 받고 싶다" 를
   * 할 수 없었습니다.
   */
  @Get(':friendId/alerts')
  async getAlerts(@CurrentUser() user: AuthUser, @Param('friendId', ParseUUIDPipe) friendId: string) {
    // 친구가 아니면 공유 설정처럼 404. 확인 없이 저장하면 없는 사람은 500(FK), 남은 아무에게나 저장됐습니다 (10-12 자동 시험)
    const friend = await this.db
      .selectFrom('social.friendships')
      .select('friend_id')
      .where('user_id', '=', user.id)
      .where('friend_id', '=', friendId)
      .executeTakeFirst();
    if (!friend) throw appError(HttpStatus.NOT_FOUND, 'NOT_FRIEND', '친구가 아닙니다');

    const row = await this.db
      .selectFrom('social.friend_alert_settings')
      .select(['battery', 'safe_zone', 'speeding', 'nearby'])
      .where('owner_id', '=', user.id)
      .where('friend_id', '=', friendId)
      .executeTakeFirst();
    if (!row) return { friendId, ...ALERT_DEFAULTS };
    return { friendId, battery: row.battery, safeZone: row.safe_zone, speeding: row.speeding, nearby: row.nearby };
  }

  @Put(':friendId/alerts')
  async setAlerts(@CurrentUser() user: AuthUser, @Param('friendId', ParseUUIDPipe) friendId: string, @Body() body: unknown) {
    const input = parseInput(alertSettingsBody, body);
    const current = await this.getAlerts(user, friendId);
    const next = { ...current, ...input };

    await this.db
      .insertInto('social.friend_alert_settings')
      .values({
        owner_id: user.id,
        friend_id: friendId,
        battery: next.battery,
        safe_zone: next.safeZone,
        speeding: next.speeding,
        nearby: next.nearby,
        updated_at: new Date(),
      })
      .onConflict((oc) =>
        oc.columns(['owner_id', 'friend_id']).doUpdateSet({
          battery: next.battery,
          safe_zone: next.safeZone,
          speeding: next.speeding,
          nearby: next.nearby,
          updated_at: new Date(),
        }),
      )
      .execute();
    return next;
  }

  /** 내 QR 에 넣을 일회용 토큰 (WBS 3.6) */
  @Post('qr-token')
  @HttpCode(HttpStatus.OK)
  issueQr(@CurrentUser() user: AuthUser) {
    return this.qr.issue(user.id);
  }

  /** QR 토큰으로 상대 찾기. 읽는 것만으로는 토큰을 버리지 않습니다 */
  @Get('by-qr')
  async byQr(@CurrentUser() user: AuthUser, @Query() query: unknown) {
    const { token } = parseInput(qrQuery, query);
    return summaryWithRelation(this.db, user.id, await this.qr.resolve(token));
  }

  @Post('requests/:requestId/accept')
  @HttpCode(HttpStatus.OK)
  accept(@CurrentUser() user: AuthUser, @Param('requestId', ParseUUIDPipe) requestId: string, @Body() body: unknown) {
    // 수락 화면에서 고른 내 공개 수준 (보완 4.3). 예전 앱은 본문 없이 보냅니다
    const input = parseInput(acceptBody, body ?? {});
    const myShare = input.locationLevel
      ? { locationLevel: input.locationLevel, shareRoute: input.shareRoute ?? false, shareBattery: input.shareBattery ?? true }
      : undefined;
    return this.requests.accept(user.id, requestId, myShare);
  }

  @Post('requests/:requestId/reject')
  @HttpCode(HttpStatus.OK)
  async reject(@CurrentUser() user: AuthUser, @Param('requestId', ParseUUIDPipe) requestId: string) {
    await this.requests.reject(user.id, requestId);
    return { singleHouseholdReleasable: false };
  }

  @Delete('requests/:requestId')
  @HttpCode(HttpStatus.NO_CONTENT)
  cancel(@CurrentUser() user: AuthUser, @Param('requestId', ParseUUIDPipe) requestId: string) {
    return this.requests.cancel(user.id, requestId);
  }

  @Get(':friendId/share-setting')
  getShareSetting(@CurrentUser() user: AuthUser, @Param('friendId', ParseUUIDPipe) friendId: string) {
    return this.shareSettings.get(user.id, friendId);
  }

  @Put(':friendId/share-setting')
  saveShareSetting(@CurrentUser() user: AuthUser, @Param('friendId', ParseUUIDPipe) friendId: string, @Body() body: unknown) {
    return this.shareSettings.save(user.id, friendId, parseInput(shareSettingBody, body));
  }
}

/** 신고 · 차단 (보완 4.11) */
@Controller()
@UseGuards(AuthGuard)
class BlocksController {
  constructor(
    private readonly blocks: BlocksService,
    private readonly friends: FriendsService,
  ) {}

  @Post('reports')
  @HttpCode(HttpStatus.OK)
  report(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.blocks.report(user.id, parseInput(reportBody, body), (me, friendId) => this.friends.remove(me, friendId));
  }

  @Get('blocks')
  list(@CurrentUser() user: AuthUser) {
    return this.blocks.list(user.id);
  }

  @Post('blocks/:userId')
  @HttpCode(HttpStatus.OK)
  block(@CurrentUser() user: AuthUser, @Param('userId', ParseUUIDPipe) userId: string) {
    return this.blocks.block(user.id, userId, (me, friendId) => this.friends.remove(me, friendId));
  }

  @Delete('blocks/:userId')
  @HttpCode(HttpStatus.OK)
  unblock(@CurrentUser() user: AuthUser, @Param('userId', ParseUUIDPipe) userId: string) {
    return this.blocks.unblock(user.id, userId);
  }
}

@Module({
  imports: [LocationModule, PushModule, RealtimeModule],
  controllers: [FriendsController, BlocksController],
  providers: [FriendsService, BlocksService, FriendRequestsService, ShareSettingsService, QrTokenService, NearbyService, ContactsService],
})
export class FriendsModule {}
