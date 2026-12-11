import { Inject, Injectable } from '@nestjs/common';

import { MAIN_DB, type MainDb } from '../database/main-database.module.js';
import { scheduledHistoryId } from '../scheduled/scheduled-message.service.js';

/**
 * 알림 내역 — 서버가 가진 부분 (WBS 9.7).
 *
 * 앱은 받은 알림을 **기기에도** 남깁니다. 그래서 인터넷이 없어도 지난 알림을 볼 수 있습니다.
 * 여기서 주는 것은 기기에 없는 것(앱을 지웠다 깔거나, 폰을 바꾸거나, 알림을 놓친 경우)을
 * 채우기 위한 것입니다. 앱이 두 목록을 id 로 합칩니다.
 *
 * **내가 받은 것만** 줍니다. 친구의 이상징후라도 나에게 알림이 가지 않았으면 여기 없습니다.
 */

export type HistoryCategory = 'safety' | 'place';

export interface HistoryEvent {
  id: string;
  type: string;
  category: HistoryCategory;
  message: string;
  createdAt: string;
  /**
   * 눌렀을 때 상세를 실제 값으로 채우는 데 씁니다 (대표 리포트 4차: 상세 화면이 늘 예시 '지원님'이었음).
   * userId·nickname = 알림의 주인공, sosId·status = SOS, track·stage = 이상징후
   */
  detail?: { userId?: string; nickname?: string; sosId?: string; status?: string; track?: string; stage?: string; title?: string; body?: string };
}

/** 한 번에 주는 최대 건수. 기기에 남은 것과 합치므로 넉넉하면 됩니다 */
const LIMIT = 100;

@Injectable()
export class HistoryService {
  constructor(@Inject(MAIN_DB) private readonly db: MainDb) {}

  async list(viewerId: string, category?: HistoryCategory): Promise<HistoryEvent[]> {
    const [sos, sosSent, zones, anomalies, scheduled] = await Promise.all([
      category === 'place' ? [] : this.sosReceived(viewerId),
      category === 'place' ? [] : this.sosSent(viewerId),
      category === 'safety' ? [] : this.zoneEvents(viewerId),
      category === 'place' ? [] : this.anomalies(viewerId),
      category === 'safety' ? [] : this.scheduledReceived(viewerId),
    ]);
    return [...sos, ...sosSent, ...zones, ...anomalies, ...scheduled].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, LIMIT);
  }

  /** 내가 받은 SOS */
  private async sosReceived(viewerId: string): Promise<HistoryEvent[]> {
    const rows = await this.db
      .selectFrom('member.sos_deliveries as d')
      .innerJoin('member.sos_events as e', 'e.id', 'd.sos_id')
      .innerJoin('member.users as u', 'u.id', 'e.user_id')
      .select(['e.id', 'e.user_id', 'u.nickname', 'e.status', 'e.created_at'])
      .where('d.recipient_user_id', '=', viewerId)
      .orderBy('e.created_at', 'desc')
      .limit(LIMIT)
      .execute();
    return rows.map((r) => ({
      id: `sos-${r.id}`,
      type: 'sos',
      category: 'safety' as const,
      message: r.status === 'cancelled' ? `${r.nickname}님이 SOS를 취소했어요` : `${r.nickname}님이 SOS를 보냈어요`,
      createdAt: r.created_at.toISOString(),
      detail: { userId: r.user_id, nickname: r.nickname, sosId: r.id, status: r.status },
    }));
  }

  /**
   * 내가 보낸 SOS (대표 리포트 73: 보낸 기록이 히스토리에 없었습니다).
   * id 를 받은 SOS 와 다르게 붙여, 내가 보내고 받기도 한 경우에도 겹치지 않게 합니다
   */
  private async sosSent(viewerId: string): Promise<HistoryEvent[]> {
    const rows = await this.db
      .selectFrom('member.sos_events')
      .select(['id', 'status', 'recipient_count', 'to_monitoring', 'created_at'])
      .where('user_id', '=', viewerId)
      .orderBy('created_at', 'desc')
      .limit(LIMIT)
      .execute();
    return rows.map((r) => ({
      id: `sos-sent-${r.id}`,
      type: 'sos',
      category: 'safety' as const,
      message:
        r.status === 'cancelled'
          ? 'SOS를 보냈다가 취소했어요'
          : r.to_monitoring
            ? 'SOS를 보냈어요 · 관제센터에 전송'
            : `SOS를 보냈어요 · ${r.recipient_count}명에게 전송`,
      createdAt: r.created_at.toISOString(),
      detail: { userId: viewerId, sosId: r.id, status: r.status },
    }));
  }

  /** 내가 알림 대상으로 지정된 안심장소의 진입·이탈 */
  private async zoneEvents(viewerId: string): Promise<HistoryEvent[]> {
    const rows = await this.db
      .selectFrom('member.safe_zone_events as e')
      .innerJoin('member.safe_zones as z', 'z.id', 'e.zone_id')
      .innerJoin('member.safe_zone_recipients as r', 'r.zone_id', 'z.id')
      .innerJoin('member.users as u', 'u.id', 'e.user_id')
      .select(['e.id', 'e.kind', 'e.occurred_at', 'z.name', 'u.nickname'])
      .where('r.friend_id', '=', viewerId)
      .orderBy('e.occurred_at', 'desc')
      .limit(LIMIT)
      .execute();
    return rows.map((r) => ({
      id: `zone-${r.id}`,
      type: r.kind === 'enter' ? 'geofenceArrive' : 'geofenceLeave',
      category: 'place' as const,
      message: r.kind === 'enter' ? `${r.nickname}님이 ${r.name}에 도착했어요` : `${r.nickname}님이 ${r.name}에서 나갔어요`,
      createdAt: r.occurred_at.toISOString(),
    }));
  }

  /**
   * 내가 받은 예약 메시지 (12-04 A32 리포트 E-03).
   * 받는 사람에게는 기기 보관함 말고는 남는 곳이 없어, 앱이 알림을 잡지 못하면(꺼진 앱에서 알림을 누름 등)
   * 알림은 왔는데 앱에서는 보이지 않았습니다. id 는 푸시 data.id 와 같아 기기 보관함과 한 줄로 합쳐집니다.
   * 매일 반복은 마지막으로 보낸 한 번만 압니다. 못 보낸 것(failed_reason)은 받지 않았으니 뺍니다
   */
  private async scheduledReceived(viewerId: string): Promise<HistoryEvent[]> {
    const rows = await this.db
      .selectFrom('member.scheduled_messages as m')
      // 보낸 사람 (12-11 대표 에러리포트: 누가 보냈는지 모름). 탈퇴했으면 이름 없이
      .leftJoin('member.users as u', 'u.id', 'm.user_id')
      .select(['m.id', 'm.title', 'm.body', 'm.sent_at', 'm.last_sent_at', 'm.user_id', 'u.nickname'])
      .where('m.target_id', '=', viewerId)
      .where('m.failed_reason', 'is', null)
      .where((eb) => eb.or([eb('m.sent_at', 'is not', null), eb('m.last_sent_at', 'is not', null)]))
      .orderBy('m.updated_at', 'desc')
      .limit(LIMIT)
      .execute();
    return rows.map((r) => {
      // 위 where 가 둘 중 하나는 있는 것만 고릅니다
      const at = (r.sent_at ?? r.last_sent_at)!;
      return {
        id: scheduledHistoryId(r.id, at),
        type: 'notice',
        category: 'place' as const,
        // 앱 usePush saveToInbox 와 같은 모양 (제목 · 내용)
        message: r.body.includes(r.title) ? r.body : `${r.title} · ${r.body}`,
        createdAt: at.toISOString(),
        // 히스토리에서 눌렀을 때 제목·내용을 따로 보여 줍니다 (대표 리포트 12-07: 눌러도 내용이 안 보였음)
        detail: { title: r.title, body: r.body, userId: r.user_id, nickname: r.nickname ?? undefined },
      };
    });
  }

  /**
   * 내 친구들의 이상징후.
   *
   * 이상징후는 "나를 친구로 등록한 사람들" 에게 갑니다 (anomaly.service.ts friendIds).
   * 그러니 내가 받은 것은 **내가 친구로 등록한 사람들** 의 이상징후입니다.
   * 회사(모니터링)만 받은 건(target='monitoring')은 제외합니다 — 나에게는 가지 않았습니다.
   */
  private async anomalies(viewerId: string): Promise<HistoryEvent[]> {
    const rows = await this.db
      .selectFrom('member.anomaly_events as a')
      .innerJoin('social.friendships as f', 'f.friend_id', 'a.user_id')
      .innerJoin('member.users as u', 'u.id', 'a.user_id')
      .select(['a.id', 'a.user_id', 'a.track', 'a.stage', 'a.detected_at', 'u.nickname'])
      .where('f.user_id', '=', viewerId)
      .where('a.target', '=', 'friends')
      .orderBy('a.detected_at', 'desc')
      .limit(LIMIT)
      .execute();
    return rows.map((r) => ({
      id: `anomaly-${r.id}`,
      type: TYPE_BY_TRACK[r.track] ?? 'noMovement',
      category: 'safety' as const,
      message: anomalyMessage(r.nickname, r.track, r.stage),
      createdAt: r.detected_at.toISOString(),
      detail: { userId: r.user_id, nickname: r.nickname, track: r.track, stage: r.stage },
    }));
  }
}

/** 이상징후 갈래 → 앱의 알림 종류 (src/types/models.ts HistoryEventType) */
const TYPE_BY_TRACK: Record<string, string> = {
  battery: 'batteryLow',
  no_signal: 'gpsLost',
  no_signal_still: 'gpsLost',
  gps_fixed: 'noMovement',
  fixed_battery_zero: 'noMovement',
  fixed_charging: 'noMovement',
};

/**
 * 단계 이름을 사람이 읽는 말로 ('48h' → '48시간', '30m' → '30분').
 * 대표 리포트 55: 히스토리에 '48h 동안' 처럼 기록용 이름이 그대로 보였습니다
 */
export function stageText(stage: string): string {
  const match = /^(\d+)([hm])$/.exec(stage);
  if (!match) return stage;
  return `${match[1]}${match[2] === 'h' ? '시간' : '분'}`;
}

function anomalyMessage(nickname: string, track: string, stage: string): string {
  switch (track) {
    case 'battery':
      if (stage === 'zero') return `${nickname}님의 전화기 배터리가 다 떨어졌어요`;
      if (stage === 'low') return `${nickname}님의 배터리가 얼마 남지 않았어요`;
      return `${nickname}님의 전화기가 꺼진 지 ${stageText(stage)}이 지났어요`;
    case 'no_signal':
      return `${nickname}님의 위치가 ${stageText(stage)} 동안 확인되지 않아요`;
    case 'no_signal_still':
      return `${nickname}님이 같은 자리에 있어요. ${stageText(stage)}째 새 위치가 오지 않았어요`;
    default:
      return `${nickname}님이 ${stageText(stage)} 동안 같은 자리에 계세요`;
  }
}
