import { useEffect, useState } from 'react';

/**
 * 지금 내 위치를 실시간으로 보고 있는 친구 (위치수집 설계서 16장, 20장 Q4 — 12-10 대표 결정 '보는 중 표시').
 *
 * 서버가 소켓 watch-mode 로 보는 사람 id 를 알려 줍니다. 보는 사람이 앱을 강제 종료하면 '그만 봄' 이 안 올 수 있어
 * 서버의 60초 갱신이 3분 동안 없으면 저절로 비웁니다 (watchMode.ts 와 같은 기준).
 */
const EXPIRE_MS = 3 * 60_000;

let viewers: string[] = [];
let at = 0;
const listeners = new Set<(ids: string[]) => void>();

export function setViewers(ids: string[]) {
  viewers = ids;
  at = Date.now();
  for (const l of listeners) l(ids);
}

function current(): string[] {
  return Date.now() - at > EXPIRE_MS ? [] : viewers;
}

export function useViewers(): string[] {
  const [ids, setIds] = useState<string[]>(current);
  useEffect(() => {
    listeners.add(setIds);
    // 만료를 반영하려고 가끔 다시 봅니다
    const timer = setInterval(() => setIds(current()), 30_000);
    return () => {
      listeners.delete(setIds);
      clearInterval(timer);
    };
  }, []);
  return ids;
}
