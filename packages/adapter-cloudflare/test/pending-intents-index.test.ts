import { env, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { listMod } from '@substrat-run/contract-tests';
import { settleCopiedWork, ulid, ulidFloor, UNSAFE_allowAllChecker } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';
import { reconcileOnWake } from '../src/reconcile-on-wake.js';

/**
 * #4282: a scope keeps its settled intents, so a read of the pending ones must not pay for them. The
 * reads are the object's own methods over a scope holding thousands of settled rows, each judged by
 * the rows it read (what a Durable Object bills) and by its plan.
 */
const INDEX = '_substrat_platform_requests_pending';
const SETTLED = 2_000;

describe('the pending intents are read by their partial index (#4282)', () => {
  const staff = platformActorId.parse(ulid());
  const alice = principalId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  let host: CloudflareScopeHost;
  // A fresh stub each time: `state.abort()` poisons the one it was called through.
  const stub = () => env.SCOPE.get(env.SCOPE.idFromName(s));

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, checker: UNSAFE_allowAllChecker });
    host.registerModule(listMod);
    await host.admin.createTenant(staff, { id: t, slug: `pending-index-${ulid().toLowerCase()}`, name: 'Pending index' });
    await host.admin.grantEntitlement(staff, t, 'list');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'list-vertical' });
    await host.admin.activateScope(staff, t, s);
    // A scope from before the index, with a history: the wake below is what gives it one. The history is
    // reports the prune keeps, so the prune beside `enqueueSweepRuns` is held to the same bound.
    const yesterday = Date.now() - 86_400_000;
    const at = new Date(yesterday).toISOString();
    await runInDurableObject(stub(), (_i, state) => {
      state.storage.sql.exec(`DROP INDEX IF EXISTS ${INDEX}`);
      state.storage.sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${SETTLED})
         INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, status, attempts, requested_at, settled_at)
         SELECT ? || printf('%016d', i), 'sweep-runs', '{}', '{}', 'done', 1, ?, ? FROM n`,
        ulidFloor(yesterday).slice(0, 10),
        at,
        at,
      );
    });
    await runInDurableObject(stub(), (_i, state) => state.abort('wake a scope from before #4282')).catch(() => undefined);
  });
  afterAll(() => host.close());

  it('a scope from before it gets the index on its next wake, and no pending read reaches the settled rows', async () => {
    const seen: { by: string; query: string; bindings: unknown[]; cursor: { rowsRead: number } }[] = [];
    let by = '';
    await runInDurableObject(stub(), (_i, state) => {
      const sql = state.storage.sql;
      const exec = sql.exec.bind(sql);
      sql.exec = ((query: string, ...bindings: unknown[]) => {
        const cursor = exec(query, ...bindings);
        if (query.includes('_substrat_platform_requests') && !query.startsWith('EXPLAIN')) seen.push({ by, query, bindings, cursor });
        return cursor;
      }) as typeof sql.exec;
    });

    // The cap `ctx.requestPlatform` counts against, then the reads of the object itself.
    by = 'ctx.requestPlatform';
    const caller = await host.getScope(alice, t, s);
    const mine = await caller.invoke<string>('platform/request', { kind: 'provision-sibling', payload: {} });
    await runInDurableObject(stub(), async (instance, state) => {
      const scope = instance as unknown as {
        enqueueSweepRuns(payload: string, by: string): Promise<string | null>;
        pendingPlatformRequestPage(after: string | null): { rows: unknown[]; pending: number };
        pendingPlatformRequests(): unknown[];
        platformRequestHistory(f: object): unknown[];
        settlePlatformRequest(id: string, status: 'done', result: null, error: null): void;
        wakeWork(): { pendingIntents: boolean };
        pendingConnectorDispatches(): number;
      };
      by = 'enqueueSweepRuns';
      expect(await scope.enqueueSweepRuns('{}', '{}')).not.toBeNull();
      by = 'page';
      expect(scope.pendingPlatformRequestPage(null)).toMatchObject({ rows: [{ id: mine }, {}], pending: 2 });
      by = 'whole read';
      expect(scope.pendingPlatformRequests()).toHaveLength(2);
      by = 'pending history';
      expect(scope.platformRequestHistory({ status: 'pending' })).toHaveLength(2);
      by = 'alarm';
      expect(scope.wakeWork().pendingIntents).toBe(true);
      by = 'connector room';
      expect(scope.pendingConnectorDispatches()).toBe(0);
      by = 'settle';
      scope.settlePlatformRequest(mine, 'done', null, null);
      by = 'reconcile on wake';
      reconcileOnWake(state.storage.sql as never, 'v-next', true, '2026-01-02T00:00:00.000Z', () => ulid());
      by = 'copy settle';
      const sql = state.storage.sql;
      settleCopiedWork(
        {
          all: (q: string, ...p: unknown[]) => sql.exec(q, ...(p as SqlStorageValue[])).toArray(),
          run: (q: string, ...p: unknown[]) => void sql.exec(q, ...(p as SqlStorageValue[])),
        } as never,
        ulid(),
        s,
        '2026-01-02T00:00:00.000Z',
      );

      const reads = new Set(seen.filter((x) => /\b(SELECT|UPDATE)\b/.test(x.query)).map((x) => x.by));
      expect([...reads].sort()).toEqual([
        'alarm', 'connector room', 'copy settle', 'ctx.requestPlatform', 'enqueueSweepRuns', 'page',
        'pending history', 'reconcile on wake', 'settle', 'whole read',
      ]);
      const costly = seen.filter((x) => x.cursor.rowsRead > 20).map((x) => `${x.by}: ${x.cursor.rowsRead} rows: ${x.query}`);
      expect(costly).toEqual([]);
      // By plan as well: every statement that asks for the pending rows, other than by id, takes the index.
      for (const x of seen.filter((r) => /status = ('pending'|\?)/.test(r.query) && /WHERE/.test(r.query) && !/WHERE id = \?/.test(r.query))) {
        const plan = sql.exec(`EXPLAIN QUERY PLAN ${x.query}`, ...(x.bindings as SqlStorageValue[])).toArray().map((r) => String(r['detail'])).join(' | ');
        expect(plan, x.by).toContain(INDEX);
      }
    });
  });
});
