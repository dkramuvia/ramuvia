import { useEffect, useRef, useState } from 'react';

import type { LatLng } from '@/types/models';

/** 새 위치까지 미끄러지듯 옮기는 시간 (위치수집 설계서 v1.0 13장: 1초 보간) */
const GLIDE_MS = 1000;
/** 화면 갱신 간격. 초당 8번이면 눈에 부드럽고 지도 마커 갱신 부담이 적습니다 */
const TICK_MS = 125;
/**
 * 다음 위치가 안 와도 진행 방향으로 앞서 그리는 최대 시간. 측정 시각부터 셉니다.
 * 12-20 통합설계안 검토 수정 ④ '짧은 예측 = 전송 간격 + 3초' (실시간 5초 → 8초), 12-24 대표 결정 '예상 위치를 보여 줌'.
 * 측정 시각부터 세야 전송 지연(1~3초)만큼 늘 뒤처지지 않습니다
 */
const PREDICT_MAX_MS = 8_000;
/** 측정 시각이 이보다 오래됐으면(밀린 위치) 받은 시각부터 셉니다 */
const MEASURED_TRUST_MS = 15_000;
/** 이보다 느리면 예측하지 않습니다 (m/s) */
const PREDICT_MIN_SPEED = 1;

const R = 6_371_000;
/** 그려진 자리와 새 위치가 이만큼 넘게 떨어져 있으면 미끄러지지 않고 바로 옮깁니다 (수정 ④ 보정 규칙) */
const JUMP_M = 500;

function distanceM(a: LatLng, b: LatLng): number {
  const dLat = ((b.latitude - a.latitude) * Math.PI) / 180;
  const dLng = ((b.longitude - a.longitude) * Math.PI) / 180;
  const x = dLng * Math.cos((((a.latitude + b.latitude) / 2) * Math.PI) / 180);
  return Math.sqrt(x * x + dLat * dLat) * R;
}

function offset(p: LatLng, distanceM: number, headingDeg: number): LatLng {
  const h = (headingDeg * Math.PI) / 180;
  const dLat = (distanceM * Math.cos(h)) / R;
  const dLng = (distanceM * Math.sin(h)) / (R * Math.cos((p.latitude * Math.PI) / 180));
  return { latitude: p.latitude + (dLat * 180) / Math.PI, longitude: p.longitude + (dLng * 180) / Math.PI };
}

const lerp = (a: LatLng, b: LatLng, k: number): LatLng => ({
  latitude: a.latitude + (b.latitude - a.latitude) * k,
  longitude: a.longitude + (b.longitude - a.longitude) * k,
});

/**
 * 친구 핀을 순간이동 대신 부드럽게 옮깁니다 (위치수집 설계서 v1.0 13장).
 *
 * 1. 새 위치가 오면 지금 그려진 자리에서 1초 동안 옮겨 갑니다.
 * 2. predict 가 켜져 있고(실시간 중) 1m/s 넘게 움직이며 방향을 알면, 다음 위치가 올 때까지
 *    진행 방향으로 앞서 그립니다 (측정 시각부터 최대 8초). 다음 위치가 오면 거기서 다시 1번.
 *    그래서 5초마다 위치가 오는 동안에는 끊기지 않고 이어서 움직입니다. 예측 위치는 화면에만 그리고 저장하지 않습니다
 *
 * 꺼져 있으면(enabled=false) 받은 자리를 그대로 돌려줍니다.
 */
export function useGlide(
  target: LatLng | null | undefined,
  options: {
    enabled: boolean;
    predict?: boolean;
    speedMps?: number | null;
    heading?: number | null;
    /** 그 위치를 잰 시각 (ISO). 예측을 여기서부터 계산합니다 */
    measuredAt?: string | null;
    /** 바뀌면(다른 친구) 옮겨 가지 않고 바로 그 자리 */
    resetKey?: string;
  },
): LatLng | null {
  const { enabled, predict, speedMps, heading, measuredAt, resetKey } = options;
  // 그려진 자리와, 그 자리가 누구(resetKey) 것인지
  const [shown, setShown] = useState<{ key?: string; pos: LatLng } | null>(null);
  const shownRef = useRef(shown);
  useEffect(() => {
    shownRef.current = shown;
  }, [shown]);

  const lat = target?.latitude;
  const lng = target?.longitude;
  const canPredict = !!predict && speedMps != null && speedMps >= PREDICT_MIN_SPEED && heading != null && Number.isFinite(heading);

  useEffect(() => {
    if (lat == null || lng == null || !enabled) return;
    const to = { latitude: lat, longitude: lng };
    const prev = shownRef.current;
    // 처음이거나 다른 친구로 바뀌었으면 옮겨 가지 않고 그 자리에서 시작
    const from = prev && prev.key === resetKey && distanceM(prev.pos, to) <= JUMP_M ? prev.pos : to;
    const startedAt = Date.now();
    const measured = measuredAt ? Date.parse(measuredAt) : NaN;
    // 예측 기준 시각: 측정 시각이 믿을 만하면 그때부터, 아니면 받은 때부터
    const base = Number.isFinite(measured) && startedAt - measured >= 0 && startedAt - measured <= MEASURED_TRUST_MS ? measured : startedAt;
    const put = (pos: LatLng) => {
      const next = { key: resetKey, pos };
      shownRef.current = next;
      setShown(next);
    };
    /** 지금 시각에 그릴 목표: 예측이 켜져 있으면 받은 자리에서 진행 방향으로 (측정 후 지난 시간 × 속도), 최대 8초 */
    const targetAt = (now: number): { pos: LatLng; done: boolean } => {
      if (!canPredict) return { pos: to, done: true };
      const ahead = Math.min(Math.max(now - base, 0), PREDICT_MAX_MS);
      return { pos: offset(to, (speedMps as number) * (ahead / 1000), heading as number), done: ahead >= PREDICT_MAX_MS };
    };
    const timer = setInterval(() => {
      const now = Date.now();
      const elapsed = now - startedAt;
      const target = targetAt(now);
      if (elapsed < GLIDE_MS) {
        // 그려진 자리에서 (움직이는) 목표까지 1초 동안 미끄러지듯
        put(lerp(from, target.pos, elapsed / GLIDE_MS));
        return;
      }
      put(target.pos);
      if (target.done) clearInterval(timer);
    }, TICK_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lng, enabled, canPredict, resetKey, measuredAt]);

  if (lat == null || lng == null) return null;
  // 꺼져 있거나, 아직 이 친구 자리를 그린 적이 없으면 받은 자리 그대로
  if (!enabled || !shown || shown.key !== resetKey) return { latitude: lat, longitude: lng };
  return shown.pos;
}
