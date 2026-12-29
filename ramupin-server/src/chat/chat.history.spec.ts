import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
} from 'kysely';
import { describe, expect, it } from 'vitest';

import type { MainDb } from '../database/main-database.module.js';
import type { GroupsService } from '../groups/groups.service.js';
import type { StorageService } from '../media/storage.service.js';
import { ChatService } from './chat.service.js';

/**
 * 12-15 대표 피그마: 대화방을 나갔다가 다시 들어가면 예전 대화가 이어져 보였습니다.
 * 다시 들어온 사람에게는 **들어온 뒤의 메시지만** 보여야 합니다 (멤버 줄의 joined_at 부터).
 * DB 는 가짜 드라이버로, 실제로 만들어지는 SQL 과 값을 확인합니다.
 */

const ME = '00000000-0000-4000-8000-000000000001';
const ROOM = '00000000-0000-4000-8000-0000000000aa';
const REJOINED_AT = new Date('2026-12-22T10:00:00.000Z');

function fakeDb(joinedAt: Date | null) {
  const queries: CompiledQuery[] = [];
  const connection: DatabaseConnection = {
    async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
      queries.push(query);
      // 내 멤버 줄의 joined_at 조회
      if (joinedAt && /from "social"\."group_members"/.test(query.sql) && /"joined_at"/.test(query.sql) && !/"chat"\."messages"/.test(query.sql)) {
        return { rows: [{ joined_at: joinedAt }] as R[] };
      }
      return { rows: [] };
    },
    async *streamQuery() {
      throw new Error('not used');
    },
  };
  const driver: Driver = {
    init: async () => undefined,
    acquireConnection: async () => connection,
    beginTransaction: async () => undefined,
    commitTransaction: async () => undefined,
    rollbackTransaction: async () => undefined,
    releaseConnection: async () => undefined,
    destroy: async () => undefined,
  };
  const db = new Kysely<unknown>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  }) as unknown as MainDb;
  return { db, queries };
}

const groups = { assertMember: async () => ({ owner_id: ME, is_direct: true }) } as unknown as GroupsService;
const storage = {} as StorageService;

describe('대화 기록은 내가 들어온 뒤부터', () => {
  it('다시 들어온 방은 다시 들어온 시각 이전 메시지를 주지 않습니다', async () => {
    const { db, queries } = fakeDb(REJOINED_AT);
    await new ChatService(db, groups, storage).messages(ME, ROOM);

    const list = queries.find((q) => /from "chat"\."messages"/.test(q.sql) && /"text"/.test(q.sql));
    expect(list).toBeDefined();
    // 바깥 목록과 페이지(50개) 계산 둘 다 joined_at 이후로 자릅니다
    expect(list!.sql.match(/"created_at" >= \$\d+/g)?.length).toBeGreaterThanOrEqual(2);
    expect(list!.parameters.filter((p) => p instanceof Date && p.getTime() === REJOINED_AT.getTime()).length).toBe(2);
  });

  it('지난 페이지(before)를 받을 때도 들어온 시각 이전으로는 가지 않습니다', async () => {
    const { db, queries } = fakeDb(REJOINED_AT);
    await new ChatService(db, groups, storage).messages(ME, ROOM, '2026-12-23T00:00:00.000Z');
    const list = queries.find((q) => /from "chat"\."messages"/.test(q.sql) && /"text"/.test(q.sql));
    expect(list!.parameters.some((p) => p instanceof Date && p.getTime() === REJOINED_AT.getTime())).toBe(true);
    expect(list!.sql).toMatch(/"created_at" < \$\d+/);
  });

  it('채팅방 목록의 미리보기도 들어온 뒤 메시지로만 만듭니다', async () => {
    const { db, queries } = fakeDb(null);
    await new ChatService(db, groups, storage).rooms(ME);
    const sql = queries[0].sql;
    expect(sql).toContain('"msg"."created_at" >= "gm"."joined_at"');
    expect(sql).toContain('"msg2"."created_at" >= "gm"."joined_at"');
  });
});
