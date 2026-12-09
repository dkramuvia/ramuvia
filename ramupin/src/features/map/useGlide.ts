import { useEffect, useRef, useState } from 'react';

import type { LatLng } from '@/types/models';

/** 새 위치까지 미끄러지듯 옮기는 시간 (위치수집 설계서 v1.0 13장: 1초 보간) */
const GLIDE_MS = 1000;
/** 화면 갱신 간격. 초당 8번이면 눈에 부드럽고 지도 마커 갱신 부담이 적습니다 */
const TICK_MS = 125;
/** 다음 위치가 안 와도 진행 방향으로 앞서 그리는 최대 시간 (13장: 최대 10초 예측) */
const PREDICT_MAX_MS = 10_000;
/** 이보다 느리면 예측하지 않습니다 (m/s) */
const PREDICT_MIN_SPEED = 1;

const R = 6_371_000;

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
 *    진행 방향으로 최대 10초 앞서 그립니다. 다음 위치가 오면 거기서 다시 1번.
 *
 * 꺼져 있으면(enabled=false) 받은 자리를 그대로 돌려줍니다.
 */
export function useGlide(
  target: LatLng | null | undefined,
  options: { enabled: boolean; predict?: boolean; speedMps?: number | null; heading?: number | null; /** 바뀌면(다른 친구) 옮겨 가지 않고 바로 그 자리 */ resetKey?: string },
): LatLng | null {
  const { enabled, predict, speedMps, heading, resetKey } = options;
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
    const from = prev && prev.key === resetKey ? prev.pos : to;
    const startedAt = Date.now();
    const put = (pos: LatLng) => {
      const next = { key: resetKey, pos };
      shownRef.current = next;
      setShown(next);
    };
    const timer = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      if (elapsed < GLIDE_MS) {
        put(lerp(from, to, elapsed / GLIDE_MS));
        return;
      }
      if (!canPredict) {
        put(to);
        clearInterval(timer);
        return;
      }
      const ahead = Math.min(elapsed - GLIDE_MS, PREDICT_MAX_MS);
      put(offset(to, (speedMps as number) * (ahead / 1000), heading as number));
      if (ahead >= PREDICT_MAX_MS) clearInterval(timer);
    }, TICK_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lng, enabled, canPredict, resetKey]);

  if (lat == null || lng == null) return null;
  // 꺼져 있거나, 아직 이 친구 자리를 그린 적이 없으면 받은 자리 그대로
  if (!enabled || !shown || shown.key !== resetKey) return { latitude: lat, longitude: lng };
  return shown.pos;
}
