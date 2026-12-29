import { describe, expect, it, vi } from 'vitest';

import { SafeZoneService, LATE_ALERT_MS } from '../safe-zones/safe-zone.service.js';
import { DWELL_MS, settleCrossing } from '../safe-zones/zone-crossing.js';
import { LocationWorker } from './location.worker.js';

/**
 * 12-29: 대표가 23:12 에 1004 의 '직장' 에 도착했는데, 도착해서 멈춘 폰이 위치를 더 보내지 않아
 * 3분 확정이 다음 날 07:38 에야 됐습니다. 워커가 1분마다 멈춘 폰을 마지막 위치로 다시 봅니다.
 */

const NOW = new Date('2026-12-28T14:16:00Z'); // 23:16 KST

function worker(opts: { pending: string[]; staying: string[]; current: Record<string, { accuracy: number | null }> }) {
  const check = vi.fn(async () => [{ crossing: 'enter' as const, notified: ['owner'] }]);
  const logProvided = vi.fn(async () => undefined);
  const pendingUsers = vi.fn(async () => opts.pending);
  const location = {
    stayingUsers: vi.fn(async (ids: string[]) => new Set(ids.filter((id) => opts.staying.includes(id)))),
    getCurrent: vi.fn(async (ids: string[]) => {
      const m = new Map<string, unknown>();
      for (const id of ids) if (opts.current[id]) m.set(id, { latitude: 37.15, longitude: 127.07, measuredAt: '2026-12-28T14:13:33Z', ...opts.current[id] });
      return m;
    }),
    logProvided,
  };
  const w = new LocationWorker({} as never, location as never, { pendingUsers, check } as never, {} as never, {} as never);
  return { w, check, logProvided, pendingUsers };
}

describe('멈춘 폰의 안심장소 확정 (settleIdleZones)', () => {
  it('머무는 중인 폰은 마지막 위치·지금 시각으로 다시 판정한다 → 3분 뒤 확정', async () => {
    const { w, check, pendingUsers, logProvided } = worker({ pending: ['ceo'], staying: ['ceo'], current: { ceo: { accuracy: 66 } } });
    await w.settleIdleZones(NOW);
    expect(pendingUsers).toHaveBeenCalledWith(new Date(NOW.getTime() - DWELL_MS));
    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith('ceo', expect.objectContaining({ accuracy: 66, measuredAt: NOW }));
    expect(logProvided).toHaveBeenCalledWith('ceo', ['owner'], 'geofence');
  });

  it('이동 중인 폰(체류 없음)은 건드리지 않는다 — 지나가기만 한 것을 도착으로 울리지 않게', async () => {
    const { w, check } = worker({ pending: ['a'], staying: [], current: { a: { accuracy: 5 } } });
    await w.settleIdleZones(NOW);
    expect(check).not.toHaveBeenCalled();
  });

  it('마지막 위치 오차가 100m 넘으면 판정하지 않는다 (기다리던 것을 지우지 않게)', async () => {
    const { w, check } = worker({ pending: ['a'], staying: ['a'], current: { a: { accuracy: 381 } } });
    await w.settleIdleZones(NOW);
    expect(check).not.toHaveBeenCalled();
  });

  it('기다리는 사람이 없으면 아무것도 읽지 않는다', async () => {
    const { w, check } = worker({ pending: [], staying: [], current: {} });
    await w.settleIdleZones(NOW);
    expect(check).not.toHaveBeenCalled();
  });

  it('지금 시각으로 보면 3분 규칙이 확정을 낸다 (다음 위치가 안 와도)', () => {
    const pendingSince = new Date('2026-12-28T14:12:12Z');
    expect(settleCrossing({ inside: false, pendingKind: 'enter', pendingSince }, 'enter', new Date('2026-12-28T14:13:33Z'))).toEqual({ action: 'none' });
    expect(settleCrossing({ inside: false, pendingKind: 'enter', pendingSince }, 'enter', NOW)).toEqual({
      action: 'confirm',
      kind: 'enter',
      occurredAt: pendingSince,
    });
  });
});

describe('늦게 확정된 안심장소 알림', () => {
  function service() {
    const sendToUsers = vi.fn(async () => undefined);
    const emitGeofence = vi.fn();
    const svc = new SafeZoneService({} as never, { emitGeofence } as never, { sendToUsers } as never);
    const send = (at: Date) =>
      (svc as unknown as { send: (...a: unknown[]) => Promise<void> }).send(['owner'], 'ceo', 'RamuVia', 'z', '직장', 'enter', at);
    return { send, sendToUsers, emitGeofence };
  }

  it('30분 안이면 보낸다', async () => {
    const { send, sendToUsers, emitGeofence } = service();
    await send(new Date(Date.now() - 4 * 60_000));
    expect(sendToUsers).toHaveBeenCalledTimes(1);
    expect(emitGeofence).toHaveBeenCalledTimes(1);
  });

  it('30분 넘게 지나 확정되면 지금 일처럼 울리지 않는다 (07:38 에 23:12 도착 알림)', async () => {
    const { send, sendToUsers, emitGeofence } = service();
    await send(new Date(Date.now() - LATE_ALERT_MS - 60_000));
    expect(sendToUsers).not.toHaveBeenCalled();
    expect(emitGeofence).not.toHaveBeenCalled();
  });
});
