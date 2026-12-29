import { Inject, Injectable, Logger } from '@nestjs/common';

import { appError } from '../common/app-error.js';
import { policyNumber, resolvePolicy } from '../config/policy.js';
import { MAIN_DB, type MainDb } from '../database/main-database.module.js';

/** 앱에 돌려주는 모양 (src/types/models.ts 의 ScheduledMessage) */
export interface ScheduledMessageResponse {
  id: string;
  targetUserId: string;
  title: string;
  body: string;
  scheduledAt: string;
  tts: boolean;
  /** 이미 보냈는지. 앱 목록에서 지난 예약을 흐리게 보여 줄 때 씁니다. 매일 반복은 늘 false */
  sent: boolean;
  /** 매일 반복 (대표 리포트 10). scheduledAt 은 다음에 갈 시각 */
  repeat: 'none' | 'daily';
}

export interface ScheduledMessageInput {
  targetUserId: string;
  title: string;
  body: string;
  scheduledAt: Date;
  tts: boolean;
  repeat: 'none' | 'daily';
  /** 받는 사람 시각 기준으로 고른 날짜·시각 "2026-10-27T08:00" (있으면 scheduledAt 대신 이걸로 계산) */
  recipientLocalTime?: string;
}

/** 이 시각(UTC)에 그 시간대의 시계가 UTC 보다 몇 ms 앞서 있는지 */
function offsetMs(at: number, timezone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(at))
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  );
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(at / 1000) * 1000;
}

/**
 * 그 시간대의 벽시계 "2026-10-27T08:00" 가 실제로 언제(UTC)인지.
 * 서머타임으로 시차가 바뀌는 날도 맞게, 구한 시각의 시차로 한 번 더 맞춥니다
 */
export function wallTimeToUtc(local: string, timezone: string): Date {
  const [date, time] = local.split('T');
  const [y, m, d] = date!.split('-').map(Number);
  const [hh, mm] = time!.split(':').map(Number);
  const guess = Date.UTC(y!, m! - 1, d!, hh!, mm!);
  let tz = timezone;
  try {
    offsetMs(guess, tz);
  } catch {
    tz = 'Asia/Seoul';
  }
  const first = guess - offsetMs(guess, tz);
  return new Date(guess - offsetMs(first, tz));
}

const DAY_MS = 86_400_000;

/**
 * 받은 예약 메시지의 알림 내역 id. 보낸 시각(sent_at·last_sent_at)과 같은 값으로 만들어,
 * 푸시 data.id 와 서버 알림 내역이 앱에서 한 줄로 합쳐집니다
 */
export function scheduledHistoryId(messageId: string, sentAt: Date): string {
  return `scheduled-${messageId}-${sentAt.getTime()}`;
}

/** 화면에서 고른 뒤 저장까지 걸리는 시간만큼은 봐줍니다 */
const PAST_GRACE_MS = 60_000;

/**
 * 한 번짜리를 지난 시각으로 저장하면 발송기가 바로 보내거나(1시간 안) 늦었다고 건너뜁니다.
 * 어느 쪽도 사용자가 바란 것이 아니라 이유를 돌려줍니다 (12-04 A32 리포트 E-05)
 */
export function assertNotPast(scheduledAt: Date, now = Date.now()) {
  if (scheduledAt.getTime() < now - PAST_GRACE_MS) throw appError(400, 'SCHEDULED_AT_PAST', '지난 시각으로는 예약할 수 없습니다');
}

/**
 * 등급별 예약 메시지 한도 (정책 scheduledMessageRecipientLimit — 키 이름은 예전 그대로).
 * 12-15 대표 피그마 (13191:6177): 일반 등급은 '두 명'이 아니라 '두 개'만. 사람 수로 세면 한 명에게 여러 개를 걸 수 있었습니다.
 * 이제 받는 사람과 상관없이 **아직 갈 예약 메시지 수**(보낸 한 번짜리는 빼고, 매일 반복은 셈)로 셉니다
 */
export const SCHEDULED_LIMIT_POLICY_KEY = 'scheduledMessageRecipientLimit';
/** 정책에 값이 없을 때 (일반 등급 기본값) */
const DEFAULT_SCHEDULED_LIMIT = 2;

/** 이미 count 개가 있을 때 하나 더 걸 수 없는지 (한도 limit). 0 이면 하나도 못 겁니다 */
export function scheduledLimitReached(count: number, limit: number): boolean {
  return count >= limit;
}

/**
 * 매일 반복이면 고른 시각이 이미 지났을 때 다음 날 같은 시각으로 옮깁니다.
 * "매일 오전 8시"를 오전 10시에 걸면 첫 메시지는 내일 오전 8시입니다
 */
export function nextOccurrence(at: Date, repeat: 'none' | 'daily', now = Date.now()): Date {
  if (repeat !== 'daily' || at.getTime() > now) return at;
  const days = Math.floor((now - at.getTime()) / DAY_MS) + 1;
  return new Date(at.getTime() + days * DAY_MS);
}

/**
 * 예약 메시지 (WBS 8.2).
 *
 * 내가 친구에게 "언제 무슨 말을 해 줘라" 를 걸어 둡니다.
 * **보내는 것은 서버가 합니다** — 약 챙기기·병원 가기 같은 용도라, 건 사람 폰이 꺼져 있어도
 * 가야 합니다.
 */
@Injectable()
export class ScheduledMessageService {
  private readonly logger = new Logger(ScheduledMessageService.name);

  constructor(@Inject(MAIN_DB) private readonly db: MainDb) {}

  async list(userId: string): Promise<ScheduledMessageResponse[]> {
    const rows = await this.db
      .selectFrom('member.scheduled_messages')
      .select(['id', 'target_id', 'title', 'body', 'scheduled_at', 'tts', 'sent_at', 'repeat'])
      .where('user_id', '=', userId)
      .orderBy('scheduled_at', 'asc')
      .execute();
    return rows.map((r) => ({
      id: r.id,
      targetUserId: r.target_id,
      title: r.title,
      body: r.body,
      scheduledAt: r.scheduled_at.toISOString(),
      tts: r.tts,
      sent: r.sent_at != null,
      repeat: r.repeat,
    }));
  }

  /** 받는 사람 시각 기준이면 받는 사람의 시간대(알림 설정에 기기가 저장해 둔 값)로 실제 시각을 구합니다 */
  private async resolveScheduledAt(input: ScheduledMessageInput): Promise<Date> {
    if (!input.recipientLocalTime) return input.scheduledAt;
    const row = await this.db
      .selectFrom('member.notification_settings')
      .select('timezone')
      .where('user_id', '=', input.targetUserId)
      .executeTakeFirst();
    return wallTimeToUtc(input.recipientLocalTime, row?.timezone ?? 'Asia/Seoul');
  }

  async create(userId: string, input: ScheduledMessageInput): Promise<ScheduledMessageResponse> {
    await this.assertFriend(userId, input.targetUserId);
    const scheduledAt = nextOccurrence(await this.resolveScheduledAt(input), input.repeat);
    assertNotPast(scheduledAt);
    // 한도 확인과 넣기를 한 트랜잭션에서, 사람 행을 잠그고 (저장을 빠르게 여러 번 눌러도 한도를 넘지 않게. safe-zone.service 와 같은 방법)
    const row = await this.db.transaction().execute(async (trx) => {
      await trx.selectFrom('member.users').select('id').where('id', '=', userId).forUpdate().executeTakeFirst();
      await this.assertUnderLimit(trx, userId, null);
      return trx
        .insertInto('member.scheduled_messages')
        .values({
          user_id: userId,
          target_id: input.targetUserId,
          title: input.title,
          body: input.body,
          scheduled_at: scheduledAt,
          tts: input.tts,
          repeat: input.repeat,
        })
        .returning(['id', 'target_id', 'title', 'body', 'scheduled_at', 'tts', 'sent_at', 'repeat'])
        .executeTakeFirstOrThrow();
    });
    return {
      id: row.id,
      targetUserId: row.target_id,
      title: row.title,
      body: row.body,
      scheduledAt: row.scheduled_at.toISOString(),
      tts: row.tts,
      sent: false,
      repeat: row.repeat,
    };
  }

  /**
   * 고치기.
   *
   * 이미 보낸 한 번짜리도 **앞으로의 시각으로 다시 예약**하면 고칠 수 있습니다 — 새로 한 번 더 보내는 것이라
   * 보냄 표시를 지웁니다. 예전에는 보낸 것을 404 로 막아, 앱에서 저장을 눌러도 아무 반응이 없었습니다
   * (12-04 A32 리포트 E-05). 상대가 받은 예전 내용은 받는 폰의 알림 보관함에 남습니다.
   */
  async update(userId: string, id: string, input: ScheduledMessageInput): Promise<ScheduledMessageResponse> {
    await this.assertFriend(userId, input.targetUserId);
    const scheduledAt = nextOccurrence(await this.resolveScheduledAt(input), input.repeat);
    assertNotPast(scheduledAt);
    // 이미 보낸 한 번짜리를 다시 예약하면 아직 갈 메시지가 하나 늘어납니다. 고치는 자기 자신은 세지 않습니다
    await this.assertUnderLimit(this.db, userId, id);
    const row = await this.db
      .updateTable('member.scheduled_messages')
      .set({
        target_id: input.targetUserId,
        title: input.title,
        body: input.body,
        scheduled_at: scheduledAt,
        tts: input.tts,
        repeat: input.repeat,
        sent_at: null,
        failed_reason: null,
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .returning(['id', 'target_id', 'title', 'body', 'scheduled_at', 'tts', 'repeat'])
      .executeTakeFirst();
    if (!row) throw appError(404, 'SCHEDULED_MESSAGE_NOT_FOUND', '고칠 수 있는 예약 메시지가 없습니다');
    return {
      id: row.id,
      targetUserId: row.target_id,
      title: row.title,
      body: row.body,
      scheduledAt: row.scheduled_at.toISOString(),
      tts: row.tts,
      sent: false,
      repeat: row.repeat,
    };
  }

  async remove(userId: string, id: string): Promise<{ ok: true }> {
    const row = await this.db
      .deleteFrom('member.scheduled_messages')
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .returning('id')
      .executeTakeFirst();
    if (!row) throw appError(404, 'SCHEDULED_MESSAGE_NOT_FOUND', '예약 메시지가 없습니다');
    return { ok: true };
  }

  /** 아직 갈 예약 메시지가 등급 한도에 찼으면 거절합니다 (12-15 대표 피그마: 일반은 2개) */
  private async assertUnderLimit(db: MainDb, userId: string, exceptId: string | null) {
    const policy = await resolvePolicy(db, userId);
    const limit = policyNumber(policy, SCHEDULED_LIMIT_POLICY_KEY, DEFAULT_SCHEDULED_LIMIT);
    let query = db
      .selectFrom('member.scheduled_messages')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('user_id', '=', userId)
      .where((eb) => eb.or([eb('repeat', '=', 'daily'), eb('sent_at', 'is', null)]));
    if (exceptId) query = query.where('id', '!=', exceptId);
    const count = await query.executeTakeFirstOrThrow();
    if (scheduledLimitReached(Number(count.n), limit)) {
      throw appError(400, 'SCHEDULED_MESSAGE_LIMIT', `예약 메시지는 ${limit}개까지 등록할 수 있습니다 (지금 등급 기준)`, { limit });
    }
  }

  /** 아직 친구인지. 친구를 끊은 뒤에도 예약이 남아 메시지가 가면 안 됩니다 */
  private async assertFriend(userId: string, targetId: string) {
    if (userId === targetId) throw appError(400, 'SELF_NOT_ALLOWED', '나에게는 예약할 수 없습니다');
    const friend = await this.db
      .selectFrom('social.friendships')
      .select('friend_id')
      .where('user_id', '=', userId)
      .where('friend_id', '=', targetId)
      .executeTakeFirst();
    if (!friend) throw appError(404, 'NOT_FRIEND', '친구가 아닙니다');
  }
}
