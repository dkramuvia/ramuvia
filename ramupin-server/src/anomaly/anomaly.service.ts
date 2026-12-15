import { Inject, Injectable, Logger } from '@nestjs/common';

import { ChatGateway } from '../chat/chat.gateway.js';
import { MAIN_DB, type MainDb } from '../database/main-database.module.js';
import { LocationService } from '../location/location.service.js';
import { LiveService } from '../location/live.service.js';
import { PushService, type PushChannel } from '../push/push.service.js';
import { SoloService } from '../solo/solo.module.js';
import {
  ALERT_PREF_LIMITS,
  ANOMALY_RULES,
  alertPrefsFor,
  detect,
  keepLowBatteryOpen,
  type AlertPrefs,
  type AnomalyTarget,
  type AnomalyTrack,
  type Detection,
} from './anomaly.rules.js';
import { pushCopy, type PushTextKey } from '../push/push-texts.js';

/**
 * 이상징후 감시 (docs/anomaly-alerts.md).
 *
 * 폰이 꺼지면 앱은 아무것도 못 하므로, "48시간 무응답" 같은 판단은 서버만 할 수 있습니다.
 * 그래서 이 서비스가 주기적으로 전체 사용자의 마지막 상태를 훑습니다.
 *
 * 한 번 돌 때 하는 일
 *   1. location.user_status 를 읽어 지금 열려 있어야 하는 단계를 계산
 *   2. 새로 생긴 단계 → member.anomaly_events 에 기록하고 알림
 *   3. 더 이상 해당하지 않는 단계 → 해제(cleared_at). 기록은 지우지 않습니다
 */
/**
 * 감시가 훑을 대상을 정하는 기준.
 *
 * ANOMALY_RULES 의 **가장 이른 단계**를 씁니다. 이보다 늦게 잡으면 첫 단계를 놓치고,
 * 이르게 잡으면 쓸데없이 많이 가져옵니다. 규칙을 바꾸면 여기도 같이 바꿔야 합니다
 * (anomaly.rules.spec.ts 가 어긋나면 잡아 줍니다).
 * 사용자가 기준을 바꿨으면(긴급 연락 시간 수정) 그중 가장 이른 시간·가장 높은 %까지 넓힙니다
 */
const SWEEP_THRESHOLDS = {
  noSignalMinutes: ANOMALY_RULES.noSignal[0].afterMinutes,
  fixedMinutes: ANOMALY_RULES.gpsFixed[0].afterMinutes,
  lowBatteryPercent: ANOMALY_RULES.lowBatteryPercent,
};

@Injectable()
export class AnomalyService {
  private readonly logger = new Logger(AnomalyService.name);

  constructor(
    @Inject(MAIN_DB) private readonly db: MainDb,
    private readonly location: LocationService,
    private readonly gateway: ChatGateway,
    private readonly push: PushService,
    private readonly solo: SoloService,
    private readonly live: LiveService,
  ) {}

  /** 한 바퀴 돌립니다. 배치(스케줄러)와 테스트에서 부릅니다 */
  async sweep(now = new Date()): Promise<{ opened: number; cleared: number }> {
    // 1) 지금 열려 있는 건부터 봅니다. 실제 이상징후만이라 수가 적습니다
    const open = await this.db
      .selectFrom('member.anomaly_events')
      .select(['id', 'user_id', 'track', 'stage'])
      .where('cleared_at', 'is', null)
      .execute();

    // 2) 조건에 해당하는 사람 + 열려 있는 사람만 가져옵니다.
    //    열려 있는 사람을 빼면 "다시 움직였으니 해제" 를 영영 못 합니다
    const openUserIds = [...new Set(open.map((e) => e.user_id))];
    const statuses = await this.location.listStatusesToCheck(await this.sweepThresholds(), openUserIds);
    if (statuses.length === 0) return { opened: 0, cleared: 0 };

    const userIds = statuses.map((s) => s.userId);
    const users = await this.db
      .selectFrom('member.users')
      .select(['id', 'nickname', 'single_household'])
      .where('id', 'in', userIds)
      .where('status', '=', 'active')
      // 숨김 모드 "서버에도 안 보내기" 중이면 위치가 오지 않는 게 당연하므로 신호 끊김·움직임 없음을 보지 않습니다
      .where((eb) =>
        eb.not(
          eb.and([
            eb('hide_all', '=', true),
            eb('hide_scope', '=', 'off_server'),
            eb.or([eb('hide_until', 'is', null), eb('hide_until', '>', now)]),
          ]),
        ),
      )
      .execute();
    const userById = new Map(users.map((u) => [u.id, u]));

    const openKeys = new Set(open.map((e) => key(e.user_id, e.track, e.stage)));
    const stillOpen = new Set<string>();
    let opened = 0;
    const inZone = await this.usersInsideSafeZone(userIds);
    const prefsById = await this.alertSettings(userIds);
    const responses = await this.checkResponses(statuses.filter((s) => userById.has(s.userId)), now);

    for (const status of statuses) {
      const user = userById.get(status.userId);
      // 탈퇴·정지된 사용자는 감시하지 않습니다
      if (!user) continue;

      const prefs: AlertPrefs = alertPrefsFor(prefsById.get(status.userId), user.single_household);
      const response = responses.get(status.userId);
      const checked = { ...status, responseChecked: !!response, noResponseSince: response?.noResponseSince ?? null };
      const found = detect(checked, now, prefs).filter(
        // 10-30 확정: 집 등 안심존 안에 있으면 "오래 안 움직임"은 보내지 않습니다 (배터리·신호 두절은 그대로).
        // 1인 가구는 집에서 안 움직이는 게 바로 위험 신호라 그대로 둡니다
        (d) => user.single_household || !inZone.has(status.userId) || !LONG_STAY_TRACKS.has(d.track),
      );

      for (const detection of found) {
        stillOpen.add(key(status.userId, detection.track, detection.stage));
        if (openKeys.has(key(status.userId, detection.track, detection.stage))) continue;
        // 1인단독은 친구가 아니라 모니터링 사이트로 (09-17 확정)
        const target: AnomalyTarget = user.single_household ? 'monitoring' : 'friends';
        await this.open(status.userId, user.nickname, detection, target, now);
        opened += 1;
      }

      // 배터리 부족은 20%(기준+10%) 를 넘게 충전될 때까지 닫지 않습니다 (경계에서 반복 알림 방지)
      const lowKey = key(status.userId, 'battery', 'low');
      if (openKeys.has(lowKey) && keepLowBatteryOpen(status.lastBattery, prefs.lowBatteryPercent)) stillOpen.add(lowKey);
    }

    // 더 이상 해당하지 않는 단계는 해제 (다시 움직였거나 전화기를 켰음).
    // 이번에 상태를 확인한 사람만 판단합니다. 위치 기록이 아예 없어진 사람을
    // "해제" 로 처리하면 실제로는 위험한데 목록에서 사라질 수 있습니다
    const checked = new Set(userIds);
    const toClear = open
      .filter((e) => checked.has(e.user_id) && !stillOpen.has(key(e.user_id, e.track, e.stage)))
      .map((e) => e.id);
    if (toClear.length > 0) {
      await this.db.updateTable('member.anomaly_events').set({ cleared_at: now }).where('id', 'in', toClear).execute();
    }

    if (opened > 0 || toClear.length > 0) {
      this.logger.log(`이상징후 감시: 새로 ${opened}건, 해제 ${toClear.length}건`);
    }
    return { opened, cleared: toClear.length };
  }

  private async open(userId: string, nickname: string, detection: Detection, target: AnomalyTarget, now: Date) {
    await this.db
      .insertInto('member.anomaly_events')
      .values({ user_id: userId, track: detection.track, stage: detection.stage, target, detected_at: now })
      // 여러 서버가 동시에 돌아도 같은 단계가 두 번 들어가지 않게 (부분 유니크 인덱스)
      .onConflict((oc) => oc.doNothing())
      .execute();

    if (target === 'friends') {
      const friendIds = await this.friendIds(userId);
      this.gateway.emitAnomaly(friendIds, {
        userId,
        nickname,
        track: detection.track,
        stage: detection.stage,
        detectedAt: now.toISOString(),
      });
      // 앱이 꺼져 있을 때는 WebSocket 이 닿지 않으므로 푸시로도 보냅니다
      await this.push
        .sendToUsers(friendIds, {
          ...(() => {
            const { key, hours } = messageFor(detection);
            return pushCopy('safetyAlertTitle', key, { nickname, hours });
          })(),
          channel: soundChannelFor(detection),
          // 대표 리포트 55: 배터리 알림은 [배터리 경고 알림] 설정·방해 금지를 따릅니다 (안 주면 SOS 로 봐 늘 울렸습니다)
          ...(detection.track === 'battery' ? { category: 'battery' as const } : {}),
          route: `/journey/${userId}`,
          // userId·nickname: 히스토리에서 눌렀을 때 실제 친구 값을 보여 주려고 (대표 리포트 4차)
          data: { track: detection.track, stage: detection.stage, userId, nickname },
        })
        // 12-04 보고서 문제 2: 서버는 알림을 만들었는데 받는 폰에 안 보였다고 해서, 몇 대에 보냈는지 남깁니다 (이름 없이 개수만)
        .then(({ sent }) => this.logger.log(`이상징후 푸시 ${detection.track}/${detection.stage}: 친구 ${friendIds.length}명, 기기 ${sent}대`))
        .catch((error: unknown) => this.logger.error(`푸시 실패: ${String(error)}`));
    }
    // monitoring 은 따로 보내지 않습니다. 모니터링 사이트가 이 표를 읽어 보여 주고, 전화는 사람이 합니다
    if (target === 'monitoring') await this.notifySoloAgencies(userId, nickname, detection);
  }

  /**
   * 1인 가구 안심 모드: 기관 연락처에 알림만 (위치는 보내지 않음, 보완 4.2).
   *   움직임 없음 = 사용자가 고른 시간(12·24·48시간) 단계에서 한 번
   *   배터리 10% 이하 = 한 번
   */
  private async notifySoloAgencies(userId: string, nickname: string, detection: Detection) {
    const inactive = ['gps_fixed', 'fixed_battery_zero', 'fixed_charging'].includes(detection.track);
    if (inactive && detection.stage === (await this.solo.inactivityStage(userId))) {
      const hours = detection.stage.replace('h', '');
      await this.solo.notifyAgencies(userId, `[라무핀] ${nickname}님이 ${hours}시간 동안 움직임이 없어요. 안부를 확인해 주세요.`, '움직임 없음 기관');
    } else if (detection.track === 'battery' && detection.stage === 'low') {
      await this.solo.notifyAgencies(userId, `[라무핀] ${nickname}님의 휴대폰 배터리가 ${ANOMALY_RULES.lowBatteryPercent}% 이하예요. 곧 연락이 끊길 수 있어요.`, '배터리 기관');
    }
  }

  /**
   * 확인 푸시 (12-15 대표 결정: 상시 깨우지 않고 필요할 때만, 응답없음부터 위험 신호 계산).
   * 새 엔진 앱인데 통신이 '갱신 지연'(생존 주기 × 2)을 넘긴 사람에게 확인 푸시를 보냅니다.
   * 답을 기다리는 푸시가 있는 사람만 돌려줍니다 — 그 사람은 응답없음이 된 때부터 두절 단계를 셉니다.
   * 푸시를 보낼 수 없는 사람(토큰 없음·옛 앱)은 빠지고, 예전처럼 마지막 통신부터 셉니다
   */
  private async checkResponses(statuses: { userId: string; lastContactAt?: Date; lastMeasuredAt: Date; engineHeartbeatSec?: number | null }[], now: Date) {
    const engineUsers = statuses.filter((s) => s.engineHeartbeatSec);
    const ids = engineUsers.map((s) => s.userId);
    const pending = await this.live.pendingSince(ids);
    for (const s of engineUsers) {
      if (pending.has(s.userId)) continue;
      const last = Math.max(s.lastMeasuredAt.getTime(), s.lastContactAt?.getTime() ?? 0);
      if (now.getTime() - last < (s.engineHeartbeatSec ?? 0) * 2 * 1000) continue;
      const sent = await this.live.check(s.userId, now.getTime()).catch(() => 0);
      if (sent > 0) pending.set(s.userId, now.getTime());
    }
    const noResponse = await this.live.noResponseSince([...pending.keys()], now.getTime());
    const out = new Map<string, { noResponseSince: Date | null }>();
    for (const id of pending.keys()) out.set(id, { noResponseSince: noResponse.get(id) ?? null });
    return out;
  }

  /** 기준을 바꾼 사람이 있으면 그만큼 넓혀서 가져옵니다. 안 넓히면 그 사람은 영영 안 잡힙니다 */
  private async sweepThresholds() {
    const row = await this.db
      .selectFrom('member.safety_settings')
      .select((eb) => [eb.fn.min('fixed_alert_hours').as('minHours'), eb.fn.max('low_battery_percent').as('maxPercent')])
      .executeTakeFirst();
    const minHours = row?.minHours == null ? null : Number(row.minHours);
    const maxPercent = row?.maxPercent == null ? null : Number(row.maxPercent);
    return {
      ...SWEEP_THRESHOLDS,
      fixedMinutes: Math.min(SWEEP_THRESHOLDS.fixedMinutes, (minHours ?? ALERT_PREF_LIMITS.defaultFixedHours) * 60),
      lowBatteryPercent: Math.max(SWEEP_THRESHOLDS.lowBatteryPercent, maxPercent ?? 0),
    };
  }

  /** 긴급 연락 시간 수정 값. 설정한 적이 없는 사람은 목록에 없고 기본값(48시간·10%)을 씁니다 */
  private async alertSettings(userIds: string[]) {
    if (userIds.length === 0) return new Map<string, { fixedHours: number | null; lowBatteryPercent: number | null }>();
    const rows = await this.db
      .selectFrom('member.safety_settings')
      .select(['user_id', 'fixed_alert_hours', 'low_battery_percent'])
      .where('user_id', 'in', userIds)
      .execute();
    return new Map(rows.map((r) => [r.user_id, { fixedHours: r.fixed_alert_hours, lowBatteryPercent: r.low_battery_percent }]));
  }

  /** 나를 친구로 등록한 사람들 (내 이상징후를 받아야 할 사람) */
  private async friendIds(userId: string): Promise<string[]> {
    const rows = await this.db
      .selectFrom('social.friendships')
      .select('user_id')
      .where('friend_id', '=', userId)
      .execute();
    return rows.map((r) => r.user_id);
  }

  /** 지금 자기 안심존(켜 둔 것) 안에 있는 사람 */
  private async usersInsideSafeZone(userIds: string[]): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await this.db
      .selectFrom('member.safe_zones')
      .select('user_id')
      .distinct()
      .where('user_id', 'in', userIds)
      .where('enabled', '=', true)
      .where('inside', '=', true)
      .execute();
    return new Set(rows.map((r) => r.user_id));
  }

  /** 모니터링 사이트 목록: 아직 안 풀린 이상징후 */
  async openEvents(limit = 100) {
    return this.db
      .selectFrom('member.anomaly_events as a')
      .innerJoin('member.users as u', 'u.id', 'a.user_id')
      .select([
        'a.id',
        'a.user_id as userId',
        'u.nickname',
        'u.public_id as publicId',
        'u.single_household as singleHousehold',
        'a.track',
        'a.stage',
        'a.target',
        'a.detected_at as detectedAt',
        'a.acknowledged_at as acknowledgedAt',
      ])
      .where('a.cleared_at', 'is', null)
      .orderBy('a.detected_at', 'desc')
      .limit(limit)
      .execute();
  }

  /**
   * 모니터링 사이트 상세: 이 사람이 지금 어떤 상태인지.
   * 전화를 걸지 말지 판단하는 데 필요한 것만 모읍니다 (마지막 위치·배터리·언제부터 그 자리인지).
   */
  async userDetail(publicId: string) {
    const user = await this.db
      .selectFrom('member.users')
      .select(['id', 'public_id as publicId', 'nickname', 'plan', 'single_household as singleHousehold', 'last_active_at as lastActiveAt'])
      .where('public_id', '=', publicId)
      .executeTakeFirst();
    if (!user) return null;

    const status = await this.location.getStatus(user.id);

    // 지난 기록까지 같이 봅니다. "처음인지 늘 그러시는지"로 판단이 갈립니다
    const events = await this.db
      .selectFrom('member.anomaly_events')
      .select(['id', 'track', 'stage', 'target', 'detected_at as detectedAt', 'cleared_at as clearedAt', 'acknowledged_at as acknowledgedAt'])
      .where('user_id', '=', user.id)
      .orderBy('detected_at', 'desc')
      .limit(30)
      .execute();

    return { user, status, events };
  }

  /** 모니터링 사이트에서 "확인함" 표시 (전화는 사람이 직접 겁니다) */
  async acknowledge(eventId: string) {
    await this.db
      .updateTable('member.anomaly_events')
      .set({ acknowledged_at: new Date() })
      .where('id', '=', eventId)
      .where('cleared_at', 'is', null)
      .execute();
  }
}

const key = (userId: string, track: string, stage: string) => `${userId}|${track}|${stage}`;

/** "한 자리에 오래 있음" 트랙 (안심존 안이면 보내지 않음). 배터리 0% 가 겹친 조합은 위험이라 뺍니다 */
const LONG_STAY_TRACKS = new Set<AnomalyTrack>(['gps_fixed', 'fixed_charging']);

/** 알람별 알림음 (요금제 안내 10-30 4-1) */
function soundChannelFor(detection: Detection): PushChannel {
  if (detection.track === 'battery' && detection.stage === 'low') return 'battery';
  // 같은 자리에 둔 채 신호가 끊긴 것은 '오래 머묾' 소리로 (12-09 대표: 회사에 있는 친구로 경보가 울림)
  if (LONG_STAY_TRACKS.has(detection.track) || detection.track === 'no_signal_still') return 'longStay';
  return 'anomaly';
}

export type { AnomalyTrack };

/** 친구에게 보여줄 문구 (docs/anomaly-alerts.md 의 메시지) */
/** 알림 문구 키와 자리 (문구는 push-texts.ts, 영어 기기는 영어로) */
function messageFor(detection: Detection): { key: PushTextKey; hours?: number } {
  const hours = detection.stage.endsWith('h') ? Number.parseInt(detection.stage, 10) : undefined;
  switch (detection.track) {
    case 'battery':
      if (detection.stage === 'low') return { key: 'batteryLow' };
      if (detection.stage === 'zero') return { key: 'phoneOff' };
      return { key: 'phoneOffHours', hours };
    case 'gps_fixed':
      return { key: 'locationFixedHours', hours };
    case 'fixed_battery_zero':
    case 'fixed_charging':
      return { key: 'checkSafety' };
    case 'no_signal':
      // 같은 문구가 여러 번 오면 새 알림인지 모릅니다. 1시간부터는 몇 시간째인지 함께 (12-04 보고서 문제 2)
      return hours ? { key: 'noSignalHours', hours } : { key: 'noSignal' };
    case 'no_signal_still':
      return hours ? { key: 'noSignalStillHours', hours } : { key: 'noSignalStill' };
  }
}
