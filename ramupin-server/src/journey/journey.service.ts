import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';

import { appError } from '../common/app-error.js';
import { MAIN_DB, type MainDb } from '../database/main-database.module.js';
import { LocationService } from '../location/location.service.js';
import { PlacesService } from '../places/places.module.js';
import { REDIS } from '../redis/redis.module.js';
import { buildJourney, type Stop } from './stay-detection.js';

/**
 * 하루 여정 (WBS 4.5, 기획 '최근 여정').
 *
 * 앱이 지금까지 목업으로 보여 주던 화면에 실제 데이터를 넣습니다.
 *
 * **공유 설정을 반드시 봅니다.** 친구 목록에 보인다고 이동 경로까지 보여도 되는 것은
 * 아닙니다. 위치 공개(location_level)와 경로 공개(share_route)가 따로 있고, 경로는
 * 별도로 켜야 보입니다. 그리고 누가 누구 위치를 봤는지 남깁니다 (위치정보법).
 */

/** 이 앱은 한국 기준으로 "오늘"을 셉니다. 시간대를 서버 설정에 맡기면 자정 경계가 어긋납니다 */
const KST_OFFSET_MS = 9 * 60 * 60_000;

/**
 * 주소 변환 결과 캐시 시간(초).
 *
 * 역지오코딩은 네이버에 돈을 내고 부르는 것이라, 같은 좌표를 매번 물어보면 안 됩니다.
 * 집·회사처럼 매일 같은 곳이 대부분이므로 캐시가 거의 다 맞습니다.
 */
const ADDRESS_TTL_SEC = 30 * 24 * 60 * 60;

export interface JourneyResponse {
  userId: string;
  date: string;
  totalDistanceM: number;
  stops: (Stop & { placeName?: string; address: string })[];
  route: { kind: 'move' | 'stay'; coordinates: { latitude: number; longitude: number }[] }[];
  batteryLevel?: number;
}

/** 기간 통계 (히스토리 > 장소 기록 위 합계) */
export interface JourneyStatsResponse {
  days: number;
  totalDistanceM: number;
  /** 머문 곳 수 (하루에 같은 곳을 두 번 가면 두 번) */
  stopCount: number;
  /** 자주 간 곳 (많이 간 순, 최대 3곳) */
  topPlaces: { name: string; count: number }[];
  /**
   * 그동안 머문 곳 (약 100m 격자로 묶음, 많이 간 순, 최대 200곳). 대표 리포트 3차:
   * 최근 7일·30일을 누르면 지도에 다녀온 곳을 보여 줍니다. 주소는 붙이지 않습니다 (주소 변환은 유료)
   */
  spots: { latitude: number; longitude: number; count: number }[];
  /**
   * 머문 곳을 다녀간 순서대로 (오래된 것부터, 최대 PATH_LIMIT 개). 12-15 대표 피그마 (13191:6159):
   * 나의 장소 기록 지도에 점만 찍혀 어떻게 움직였는지 몰랐습니다 → 앱이 이 순서로 선을 잇습니다.
   * 같은 곳(약 100m 격자)이 연달아 나오면 한 번만 넣습니다
   */
  path: { latitude: number; longitude: number }[];
}

/** 기간 지도에 잇는 점 수 한도. 30일이면 하루 열 곳 남짓이라 넉넉합니다 */
export const PATH_LIMIT = 600;

/**
 * 날마다의 머문 곳(오늘부터 거꾸로 받은 날 순서)을 다녀간 순서 한 줄로 잇습니다.
 * 연달아 같은 격자는 하나로, 한도를 넘으면 최근 것을 남깁니다
 */
export function visitPath(daysNewestFirst: { latitude: number; longitude: number }[][]): { latitude: number; longitude: number }[] {
  const path: { latitude: number; longitude: number }[] = [];
  let lastCell: string | null = null;
  for (const stops of [...daysNewestFirst].reverse()) {
    for (const stop of stops) {
      const cell = placeCell(stop.latitude, stop.longitude);
      if (cell === lastCell) continue;
      lastCell = cell;
      path.push({ latitude: stop.latitude, longitude: stop.longitude });
    }
  }
  return path.slice(-PATH_LIMIT);
}

/** 자주 간 곳을 묶는 격자 (소수 셋째 자리 ≈ 100m). 같은 건물 안에서 조금씩 다른 좌표를 한 곳으로 셉니다 */
const placeCell = (latitude: number, longitude: number) => `${latitude.toFixed(3)},${longitude.toFixed(3)}`;

@Injectable()
export class JourneyService {
  private readonly logger = new Logger(JourneyService.name);

  constructor(
    @Inject(MAIN_DB) private readonly db: MainDb,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly location: LocationService,
    private readonly places: PlacesService,
  ) {}

  /**
   * 그 사람의 하루 여정. 볼 수 없는 사이면 null 입니다.
   *
   * 없는 것과 못 보는 것을 굳이 구분하지 않습니다 — 오류로 알려 주면
   * "이 사람은 경로를 안 켰구나" 라는 사실 자체가 새어 나갑니다.
   */
  async today(viewerId: string, targetId: string, date?: string): Promise<JourneyResponse | null> {
    if (viewerId !== targetId && !(await this.canSeeRoute(viewerId, targetId))) return null;

    const { from, to, dateText } = dayRange(date);
    const rows = await this.dayRows(targetId, from, to);
    await this.location.logAccess([targetId], viewerId, 'journey');
    if (rows.length === 0) return { userId: targetId, date: dateText, totalDistanceM: 0, stops: [], route: [] };

    const journey = buildJourney(rows.map((r) => ({ latitude: r.latitude, longitude: r.longitude, accuracy: r.accuracy, measuredAt: r.measured_at })));
    const stops = mergeSameAddress(await Promise.all(journey.stops.map((stop) => this.describe(stop))));

    const status = await this.location.getStatus(targetId);
    return {
      userId: targetId,
      date: dateText,
      totalDistanceM: journey.totalDistanceM,
      stops,
      route: journey.route,
      ...(status?.lastBattery != null ? { batteryLevel: status.lastBattery } : {}),
    };
  }

  /**
   * 내 최근 며칠 합계: 이동 거리, 머문 곳 수, 자주 간 곳 (TODO 였던 "기간 합계·자주 간 장소 서버 통계").
   * 날마다 하루 여정과 같은 방법(buildJourney)으로 셉니다. 보관 기간이 지난 날은 기록이 없어 0 입니다.
   * 주소는 자주 간 3곳에만 붙입니다 (주소 변환은 유료라 머문 곳마다 부르지 않음)
   */
  async stats(userId: string, days: number): Promise<JourneyStatsResponse> {
    const today = dayRange();
    let totalDistanceM = 0;
    let stopCount = 0;
    const cells = new Map<string, { count: number; stop: Stop }>();
    const dayStops: Stop[][] = [];
    for (let i = 0; i < days; i += 1) {
      const from = new Date(today.from.getTime() - i * 24 * 60 * 60_000);
      const rows = await this.dayRows(userId, from, new Date(from.getTime() + 24 * 60 * 60_000));
      if (rows.length === 0) continue;
      const journey = buildJourney(rows.map((r) => ({ latitude: r.latitude, longitude: r.longitude, accuracy: r.accuracy, measuredAt: r.measured_at })));
      totalDistanceM += journey.totalDistanceM;
      stopCount += journey.stops.length;
      dayStops.push(journey.stops);
      for (const stop of journey.stops) {
        const key = placeCell(stop.latitude, stop.longitude);
        const cell = cells.get(key);
        if (cell) cell.count += 1;
        else cells.set(key, { count: 1, stop });
      }
    }
    const sorted = [...cells.values()].sort((a, b) => b.count - a.count);
    const top = sorted.slice(0, 3);
    const spots = sorted.slice(0, 200).map(({ count, stop }) => ({ latitude: stop.latitude, longitude: stop.longitude, count }));
    const topPlaces = await Promise.all(
      top.map(async ({ count, stop }) => {
        const place = await this.describe(stop);
        return { name: place.placeName || place.address, count };
      }),
    );
    return { days, totalDistanceM: Math.round(totalDistanceM), stopCount, topPlaces: topPlaces.filter((p) => p.name), spots, path: visitPath(dayStops) };
  }

  /**
   * 하루치 점: 원본 좌표 + 체류 구간. 원본이 없는 날(7일 지난 날)은 이동 구간 경로까지 (설계서 20장 Q6, 12-10)
   */
  private async dayRows(userId: string, from: Date, to: Date) {
    const raw = await this.location.dayPoints(userId, from, to);
    const summary = await this.location.daySummaryPoints(userId, from, to, raw.length === 0);
    if (summary.length === 0) return raw;
    // 같은 시각이면 체류 점을 앞에 (머문 곳이 끝난 뒤 출발 점이 이어지게)
    return [...summary, ...raw].sort((a, b) => a.measured_at.getTime() - b.measured_at.getTime());
  }

  /** 이 사람이 나에게 이동 경로를 공개했는지 (친구이면서 경로 공유를 켠 경우만) */
  private async canSeeRoute(viewerId: string, targetId: string): Promise<boolean> {
    const [share, user] = await Promise.all([
      this.db
        .selectFrom('social.friend_share_settings')
        .select(['location_level', 'share_route'])
        .where('owner_id', '=', targetId)
        .where('friend_id', '=', viewerId)
        .executeTakeFirst(),
      this.db.selectFrom('member.users').select(['hide_all', 'hide_until']).where('id', '=', targetId).executeTakeFirst(),
    ]);
    // 숨김 모드를 켜 두었으면 경로 공유와 상관없이 가립니다 (WBS 9.5)
    if (user?.hide_all && (!user.hide_until || user.hide_until.getTime() > Date.now())) return false;
    return !!share && share.location_level !== 'hidden' && share.share_route;
  }

  /** 좌표에 주소·건물 이름을 붙입니다. 실패해도 여정은 보여 줍니다 */
  private async describe(stop: Stop): Promise<Stop & { placeName?: string; address: string }> {
    const key = addressKey(stop.latitude, stop.longitude);
    try {
      const cached = await this.redis.get(key);
      if (cached) return { ...stop, ...(JSON.parse(cached) as { placeName?: string; address: string }) };

      if (!this.places.enabled) return { ...stop, address: '' };
      const place = await this.places.reverse(stop.latitude, stop.longitude);
      const described = { address: place.address, ...(place.placeName ? { placeName: place.placeName } : {}) };
      await this.redis.set(key, JSON.stringify(described), 'EX', ADDRESS_TTL_SEC);
      return { ...stop, ...described };
    } catch (error) {
      // 주소를 못 가져왔다고 "오늘 어디 있었나"를 통째로 못 보여 주면 안 됩니다
      this.logger.warn(`주소 변환 실패: ${String(error)}`);
      return { ...stop, address: '' };
    }
  }
}

/**
 * 좌표를 소수 넷째 자리(약 11m)로 잘라 캐시 열쇠로 씁니다.
 * 같은 건물에서 몇 m 흔들린 좌표가 전부 다른 열쇠가 되면 캐시가 소용없습니다.
 */
/**
 * 주소가 같은 머문 곳이 연달아 나오면 하나로 (대표 리포트 82: 같은 주소가 반복 나열됨).
 * 거리로는 100m 를 넘어도 같은 건물(큰 단지)이면 사람이 보기엔 한 곳입니다. 지도 경로선은 그대로 둡니다
 */
function mergeSameAddress<T extends Stop & { placeName?: string; address: string }>(stops: T[]): T[] {
  const out: T[] = [];
  for (const stop of stops) {
    const prev = out[out.length - 1];
    if (prev && stop.address && prev.address === stop.address && (prev.placeName ?? '') === (stop.placeName ?? '')) {
      // 앞 장소에 도착한 시각은 그대로, 떠난 시각은 뒤 장소의 것으로 (뒤가 아직 머무는 중이면 비움)
      if (stop.leftAt) prev.leftAt = stop.leftAt;
      else delete prev.leftAt;
      continue;
    }
    out.push({ ...stop });
  }
  return out;
}

const addressKey = (latitude: number, longitude: number) => `place:addr:${latitude.toFixed(4)},${longitude.toFixed(4)}`;

/** 'YYYY-MM-DD' (한국 기준) 하루의 시작·끝 */
export function dayRange(date?: string): { from: Date; to: Date; dateText: string } {
  const text = date ?? new Date(Date.now() + KST_OFFSET_MS).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw appError(HttpStatus.BAD_REQUEST, 'BAD_DATE', '날짜 형식이 올바르지 않습니다');
  const from = new Date(`${text}T00:00:00+09:00`);
  // 형식만 맞고 없는 날(2026-13-45)이면 Invalid Date 가 쿼리까지 가서 500 이었습니다. 되돌려 같은 날인지 봅니다 (10-12 자동 시험)
  if (Number.isNaN(from.getTime()) || new Date(from.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10) !== text) {
    throw appError(HttpStatus.BAD_REQUEST, 'BAD_DATE', '날짜 형식이 올바르지 않습니다');
  }
  return { from, to: new Date(from.getTime() + 24 * 60 * 60_000), dateText: text };
}
