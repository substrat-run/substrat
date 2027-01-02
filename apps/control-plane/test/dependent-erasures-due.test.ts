import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, ControlPlaneDO, tenantDueWorkName, type TenantDueItem } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, storePersonActors, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { DEPENDENT_ERASURE_PASS_MAX, DEPENDENT_ERASURE_RETRY_MS, nextDependentErasureAt, ulid } from '@substrat-run/kernel';
import worker, { TenantDueWorkDO } from '../src/worker.js';

/**
 * K-63 with K-69: the erasures owed to a master's dependents (their people doors) are tried on the tenant's
 * alarm too, in the same `erasures` item as its owed subject erasures, doors first. The directory arms the
 * item when it holds a door's row or keeps one owed; the pass arms it for a row it meets, and still tries the
 * row itself, claimed, so the two try it once. An idle tenant holds no item.
 */
const actor = platformActorId.parse(ulid());
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));

let t: TenantId;
/** Two dependent scopes of one app, whose doors answer (`up`) or are down (`down`). */
let up: ScopeId;
let down: ScopeId;
/** A third, whose door a test turns up or down. */
let flip: ScopeId;
/** Each door by its scope: both scopes are served by the one app's script, and the ask names the scope. */
const doorOf = new Map<string, 'up' | 'down'>();
const asked: string[] = [];

/** What the alarm needs to reach a deployment: the doors, by the scope's script. */
const reach = {
  PLATFORM_SECRET: 'test-secret',
  DISPATCH: {
    get: () => ({
      fetch: async (input: string | Request, init?: RequestInit) => {
        const request = new Request(input as string, init);
        if (new URL(request.url).pathname === '/internal/people/logins') {
          asked.push('logins');
          return Response.json({ subs: ['user-1'] });
        }
        if (new URL(request.url).pathname !== '/internal/people/erase') return new Response('not here', { status: 404 });
        const door = doorOf.get(((await request.json()) as { scopeId?: string }).scopeId ?? '');
        if (!door) return new Response('not here', { status: 404 });
        asked.push(door);
        return door === 'up' ? Response.json({ logins: 1, seats: 1 }) : new Response('away', { status: 503 });
      },
    }),
  },
};

beforeAll(async () => {
  const h = host();
  t = tenantId.parse(ulid());
  await h.admin.createTenant(actor, { id: t, slug: `dep-due-${t.toLowerCase()}`, name: 'Dependent due' });
  const slug = `acme/notes-${t.toLowerCase().slice(-10)}`;
  const versionId = ulid();
  await h.admin.registerVertical(actor, { slug, name: slug, source: 'cli', ownerTenant: t });
  await h.admin.publishVersion(actor, {
    id: versionId, verticalSlug: slug, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: `m-${versionId}`, permissionDigest: 'p', migrationDigest: 'g',
    deploymentRef: `notes-${versionId.toLowerCase()}`, manifestJson: JSON.stringify({}),
  });
  await h.admin.setVerticalServing(actor, slug, { versionId, ref: `notes-${versionId.toLowerCase()}`, doClasses: [], migrationTag: 'v1' });
  [up, down, flip] = [scopeId.parse(ulid()), scopeId.parse(ulid()), scopeId.parse(ulid())];
  for (const [s, door] of [[up, 'up'], [down, 'down'], [flip, 'down']] as const) {
    await h.provisionScope(actor, { tenantId: t, scopeId: s, vertical: slug });
    await h.admin.activateScope(actor, t, s);
    doorOf.set(s, door);
  }
});

function ownerOf(tenant: string) {
  const ns = Reflect.get(env, 'TENANT_DUE_WORK') as DurableObjectNamespace;
  return ns.get(ns.idFromName(tenantDueWorkName(tenant)));
}

/** Fire the tenant's alarm with its `erasures` row due now, in one turn of its object. */
async function fire(tenant: string, more: Record<string, unknown> = {}) {
  await runInDurableObject(ownerOf(tenant), async (_instance, state) => {
    const owner = new TenantDueWorkDO(state, { ...env, ...reach, ...more } as never);
    await owner.ensure(tenant, [{ kind: 'erasures', unit: tenant, dueAt: Date.now() - 1 }]);
    await state.storage.setAlarm(Date.now() + 60_000);
    await owner.alarm();
  });
}

const itemOf = (tenant: string) =>
  runInDurableObject(ownerOf(tenant), async (_instance, state) => ({
    row: await state.storage.get<{ nextAt: number }>(`row:erasures:${tenant}`),
    alarm: await state.storage.getAlarm(),
  }));

/** Rows the directory read and wrote while `run` went on, per table (`rowsRead`, `rowsWritten`, index entries included). */
async function rowsBy(run: () => Promise<unknown>): Promise<{ read: Record<string, number>; written: Record<string, number> }> {
  const table = (q: string): string => /\b(?:INTO|UPDATE|FROM)\s+"?([A-Za-z_][A-Za-z0-9_]*)/i.exec(q)?.[1] ?? q.slice(0, 40);
  await runInDurableObject(directory(), (_i, state) => {
    const sql = state.storage.sql;
    const exec = sql.exec.bind(sql);
    const open: { q: string; c: { rowsRead: number; rowsWritten: number } }[] = [];
    Object.assign(globalThis, { __depDueOpen: open, __depDueExec: exec });
    sql.exec = ((q: string, ...b: unknown[]) => {
      const c = exec(q, ...b);
      open.push({ q, c });
      return c;
    }) as typeof sql.exec;
  });
  try {
    await run();
  } finally {
    // eslint-disable-next-line no-unsafe-finally
    return runInDurableObject(directory(), (_i, state) => {
      const g = globalThis as unknown as { __depDueOpen: { q: string; c: { rowsRead: number; rowsWritten: number } }[]; __depDueExec: typeof state.storage.sql.exec };
      state.storage.sql.exec = g.__depDueExec;
      const read: Record<string, number> = {};
      const written: Record<string, number> = {};
      for (const { q, c } of g.__depDueOpen) {
        // Drain the cursor first, so a read counts every row it stepped over.
        for (const _row of c as unknown as Iterable<unknown>) void _row;
        if (c.rowsRead) read[table(q)] = (read[table(q)] ?? 0) + c.rowsRead;
        if (c.rowsWritten) written[table(q)] = (written[table(q)] ?? 0) + c.rowsWritten;
      }
      return { read, written };
    });
  }
}

const doorsOf = async (tenant: TenantId) => (await host().admin.owedErasures!(actor, tenant)).dependents;
const ownOf = async (subject: string) => (await host().admin.owedErasures!(actor, t)).erasures.find((e) => e.subjectId === subject);

/** Move a subject's rows in either ledger to `ms` from now. */
const dueIn = (subject: string, ms: { door?: number; own?: number }) =>
  runInDurableObject(directory(), (_i, state) => {
    const at = (d: number) => new Date(Date.now() + d).toISOString();
    if (ms.door !== undefined) state.storage.sql.exec('UPDATE _substrat_dependent_erasures SET next_at = ? WHERE subject_id = ?', at(ms.door), subject);
    if (ms.own !== undefined) state.storage.sql.exec('UPDATE _substrat_owed_erasures SET next_at = ? WHERE subject_id = ?', at(ms.own), subject);
  });

describe("the tenant alarm's owed dependent erasures (K-63, K-69)", () => {
  it('is armed by the directory one rung after a door is held, at the next try of one kept owed, and not for one that answered', async () => {
    const armed: TenantDueItem[] = [];
    const capture = {
      idFromName: (name: string) => name,
      get: () => ({ ensure: async (_to: string, items: TenantDueItem[]) => void armed.push(...items) }),
    };
    const other = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const audit = () => ({ id: ulid(), actor, action: 'eraseAtDependents', tenantId: other, scopeId: null, vertical: null, before: null, after: null, at: new Date().toISOString() });
    await runInDurableObject(directory(), async (_instance, state) => {
      const plane = new ControlPlaneDO(state, { ...env, ...reach, TENANT_DUE_WORK: capture } as never);
      const before = Date.now();
      await plane.holdDependentErasures(other, 'ann', [{ vertical: 'notes', scopeId: s }]);
      await vi.waitFor(() => expect(armed).toHaveLength(1));
      expect(armed[0]!.dueAt).toBeGreaterThanOrEqual(before + DEPENDENT_ERASURE_RETRY_MS);
      const kept = audit();
      await plane.recordDependentErasures(other, 'ann', [{ vertical: 'notes', scopeId: s, outcome: 'outstanding', attempts: 2, error: 'away' }], kept);
      await vi.waitFor(() => expect(armed).toHaveLength(2));
      expect(armed[1]).toEqual({ kind: 'erasures', unit: other, dueAt: Date.parse(nextDependentErasureAt(kept.at, 2)) });
      await plane.recordDependentErasures(other, 'ann', [{ vertical: 'notes', scopeId: s, outcome: 'erased', logins: 1, seats: 1, attempts: 3 }], audit());
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(armed).toHaveLength(2);
  });

  it('asks the doors first, so own data goes on past an answered door in the same run; a door down holds up no other; wakes at the earliest left', async () => {
    const h = host();
    const subject = ulid();
    await h.admin.holdDependentErasures!(actor, t, subject, [{ vertical: 'notes', scopeId: up }, { vertical: 'notes', scopeId: down }]);
    // The dependent's own data at `up`, owed behind its door. Both held a rung on (the request asks itself
    // first), so moved to due now, as a request that died before its outcomes were kept leaves them a rung later.
    await h.admin.holdOwedErasure!(actor, t, up, subject, null);
    await runInDurableObject(directory(), (_i, state) => {
      const past = new Date(Date.now() - 1_000).toISOString();
      state.storage.sql.exec('UPDATE _substrat_dependent_erasures SET next_at = ? WHERE subject_id = ?', past, subject);
      state.storage.sql.exec('UPDATE _substrat_owed_erasures SET next_at = ? WHERE subject_id = ?', past, subject);
    });
    asked.length = 0;

    await fire(t);
    expect(asked.sort()).toEqual(['down', 'up']);
    // `up` answered and left the ledger; `down` is kept, one try on, on its own ladder.
    const doors = (await doorsOf(t)).filter((d) => d.subjectId === subject);
    expect(doors).toMatchObject([{ scopeId: down, attempts: 1 }]);
    // Its door answered first, so the own data was tried in this run rather than waiting on the door.
    const own = (await h.admin.owedErasures!(actor, t)).erasures.filter((e) => e.subjectId === subject);
    expect(own.map((e) => e.reason ?? '')).not.toContainEqual(expect.stringContaining('people door'));
    const next = [...doors.map((d) => Date.parse(d.nextAt)), ...own.map((e) => Date.parse(e.nextAt))];
    const { row, alarm } = await itemOf(t);
    expect(row?.nextAt).toBe(Math.min(...next));
    expect(alarm).toBe(Math.min(...next));
  });

  it("finds the person's store actors before the door is asked, and keeps them on the row of the own data", async () => {
    const h = host();
    const slug = `acme/shelf-${t.toLowerCase().slice(-10)}`;
    const versionId = ulid();
    const ref = `shelf-${versionId.toLowerCase()}`;
    await h.admin.registerVertical(actor, { slug, name: slug, source: 'cli', ownerTenant: t });
    await h.admin.publishVersion(actor, {
      id: versionId, verticalSlug: slug, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: ref,
      manifestJson: JSON.stringify({
        version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', digests: { manifest: 'm', permission: 'p', migration: 'g' },
        scopeStores: [{ binding: 'GRAPH', driver: 'graph' }],
      }),
    });
    await h.admin.setVerticalServing(actor, slug, { versionId, ref, doClasses: [], migrationTag: 'v1' });
    const s = scopeId.parse(ulid());
    await h.provisionScope(actor, { tenantId: t, scopeId: s, vertical: slug });
    await h.admin.activateScope(actor, t, s);
    const signIn = { issuer: 'https://issuer.example', clientId: 'app' };
    await h.admin.recordScopeSignIn!(actor, t, s, signIn);
    doorOf.set(s, 'up');
    const subject = ulid();
    await h.admin.holdDependentErasures!(actor, t, subject, [{ vertical: slug, scopeId: s }]);
    await dueIn(subject, { door: -1_000 });
    asked.length = 0;
    const KEY = 'store-actor-key-0123456789abcdef0123456789abcdef';
    await fire(t, { STORE_ACTOR_KEYS: KEY });
    expect(asked).toEqual(['logins', 'up']);
    const [row] = (await h.admin.dueOwedErasures!(actor, '9999-01-01T00:00:00.000Z', 100, t)).filter((e) => e.subjectId === subject);
    expect(row).toMatchObject({ scopeId: s, found: await storePersonActors([KEY], signIn.issuer, 'user-1') });
  });

  it('puts own data due 3 s before its door off to that door, counting no try, and takes it in the run the door answers in; with the door still down, nothing is due before the door', async () => {
    for (const door of ['up', 'down'] as const) {
      const subject = ulid();
      doorOf.set(flip, 'down');
      await host().admin.holdDependentErasures!(actor, t, subject, [{ vertical: 'notes', scopeId: flip }]);
      await host().admin.holdOwedErasure!(actor, t, flip, subject, null);
      // The trial's case: the own data due, its door 3 s after it. The run finds the door owed: the own data is not tried,
      // only put off to the door's next ask, and the item wakes for that, not a rung later.
      await dueIn(subject, { own: -1_000, door: 3_000 });
      const doorAt = (await doorsOf(t)).find((d) => d.subjectId === subject)!.nextAt;
      asked.length = 0;
      await fire(t);
      expect(asked, door).toEqual([]);
      expect(await ownOf(subject), door).toMatchObject({ attempts: 0, nextAt: doorAt, reason: expect.stringContaining('people door') });
      expect((await itemOf(t)).row?.nextAt, door).toBe(Date.parse(doorAt));
      // 3 s on, both are due, and the door is asked first.
      await dueIn(subject, { door: -1_000, own: -1_000 });
      doorOf.set(flip, door);
      await fire(t);
      expect(asked, door).toEqual([door]);
      const own = await ownOf(subject);
      if (door === 'up') {
        // Its door answered, so the own data was tried in the same run, once.
        expect(own === undefined || (own.attempts === 1 && !own.reason.includes('people door')), JSON.stringify(own)).toBe(true);
      } else {
        // The door is one try on, a rung away, and the own data is put off to it again, still with no try counted:
        // nothing is due a second from now, and the item does not wake within a minute.
        const [kept] = (await doorsOf(t)).filter((d) => d.subjectId === subject);
        expect(kept).toMatchObject({ attempts: 1 });
        expect(own).toMatchObject({ attempts: 0, nextAt: kept!.nextAt });
        const soon = new Date(Date.now() + 1_000).toISOString();
        expect((await host().admin.dueOwedErasures!(actor, soon, 100, t)).filter((e) => e.subjectId === subject)).toEqual([]);
        expect((await host().admin.dueDependentErasures!(actor, soon, 100, t)).filter((d) => d.subjectId === subject)).toEqual([]);
        expect(((await itemOf(t)).row?.nextAt ?? 0) - Date.now()).toBeGreaterThan(60_000);
      }
    }
  });

  it('does not wait for an app that is being moved: nothing is sent, each row stays owed, and it is asked once the move is over', async () => {
    const subjects = [ulid(), ulid()];
    doorOf.set(flip, 'up');
    for (const subject of subjects) await host().admin.holdDependentErasures!(actor, t, subject, [{ vertical: 'notes', scopeId: flip }]);
    const due = async () => { for (const subject of subjects) await dueIn(subject, { door: -1_000 }); };
    const kept = async () => (await doorsOf(t)).filter((d) => subjects.includes(d.subjectId));
    // A door that was down above keeps the mark of its call for a while, which holds a move back.
    const unmark = () => runInDurableObject(directory(), (_i, state) => void state.storage.sql.exec("DELETE FROM scope_sign_in_detached WHERE scope_id = ? AND version_id = ''", flip));
    await unmark();
    expect(await runInDurableObject(directory(), (plane) => (plane as unknown as ControlPlaneDO).markScopeMove(t, flip, ulid()))).toHaveProperty('mark');
    await due();
    asked.length = 0;
    const started = Date.now();
    await fire(t);
    // A request waits up to 5 s for a move; a run waits for neither row.
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(asked).toEqual([]);
    expect(await kept()).toMatchObject(subjects.map(() => ({ attempts: 1 })));
    expect((await kept()).map((d) => JSON.stringify(d))).toEqual(subjects.map(() => expect.stringContaining('is being moved')));

    await unmark();
    await due();
    await fire(t);
    expect(asked).toEqual(['up', 'up']);
    expect(await kept()).toEqual([]);
  });

  it("leaves the own data due with its door when a run stops between the door's answer and the own data, and the next run tries it once", async () => {
    const subject = ulid();
    doorOf.set(flip, 'down');
    await host().admin.holdDependentErasures!(actor, t, subject, [{ vertical: 'notes', scopeId: flip }]);
    await host().admin.holdOwedErasure!(actor, t, flip, subject, null);
    await dueIn(subject, { own: -1_000, door: 3_000 });
    await fire(t);
    // Both due; the door answers, and the run stops before the own data.
    await dueIn(subject, { door: -1_000, own: -1_000 });
    await host().admin.recordDependentErasures!(actor, t, subject, [
      { vertical: 'notes', scopeId: flip, outcome: 'erased', logins: 1, seats: 1, attempts: 1 },
    ]);
    const own = await ownOf(subject);
    expect(own).toMatchObject({ attempts: 0 });
    expect(Date.parse(own!.nextAt)).toBeLessThanOrEqual(Date.now());
    asked.length = 0;
    await fire(t);
    expect(asked).toEqual([]);
    const after = await ownOf(subject);
    expect(after === undefined || (after.attempts === 1 && !after.reason.includes('people door')), JSON.stringify(after)).toBe(true);
  });

  it('backs off when a due row cannot be claimed, for either ledger, rather than waking again within a second', async () => {
    // The directory as the item's run sees it, with one claim throwing: every other call goes through.
    const throwing = (method: string) => {
      const ns = env.CONTROL_PLANE;
      return {
        idFromName: (name: string) => ns.idFromName(name),
        get: (id: DurableObjectId) => {
          const stub = ns.get(id);
          return new Proxy(stub, {
            get: (target, prop) => (prop === method ? async () => { throw new Error('the directory did not answer'); } : Reflect.get(target, prop)),
          });
        },
      };
    };
    for (const [method, hold] of [
      ['claimDependentErasure', async (subject: string) => host().admin.holdDependentErasures!(actor, t, subject, [{ vertical: 'notes', scopeId: up }])],
      ['claimOwedErasure', async (subject: string) => host().admin.holdOwedErasure!(actor, t, up, subject, null)],
    ] as const) {
      const subject = ulid();
      await hold(subject);
      await runInDurableObject(directory(), (_i, state) => {
        const past = new Date(Date.now() - 1_000).toISOString();
        state.storage.sql.exec('UPDATE _substrat_dependent_erasures SET next_at = ? WHERE subject_id = ?', past, subject);
        state.storage.sql.exec('UPDATE _substrat_owed_erasures SET next_at = ? WHERE subject_id = ?', past, subject);
      });
      // Each run below starts from no item, so a back-off left by the one before cannot pass for this one's.
      const fresh = () => runInDurableObject(ownerOf(t), async (_i, state) => void (await state.storage.delete(`row:erasures:${t}`)));
      await fresh();
      asked.length = 0;
      const before = Date.now();
      await fire(t, { CONTROL_PLANE: throwing(method) });
      // Not claimed, so not tried: still due, and the item looks again after its first back-off (a minute), not at once.
      expect(asked, method).toEqual([]);
      const { row } = await itemOf(t);
      expect((row?.nextAt ?? 0) - before, method).toBeGreaterThanOrEqual(55_000);
      expect((await itemOf(t)).row, method).toMatchObject({ attempts: 1 });
      // The claim answers again: the next run tries the row and the item is back on the rows' own times.
      await fresh();
      await fire(t);
      const left = [...(await doorsOf(t)), ...(await host().admin.owedErasures!(actor, t)).erasures].filter((r) => r.subjectId === subject);
      expect(left.every((r) => Date.parse(r.nextAt) > Date.now()), method).toBe(true);
    }
    // A full batch whose every claim throws: more rows are due than one run takes, and still the item backs off, since
    // the earliest left is a row it took and could not move. (A batch that moves its rows goes on at once.)
    const crowd = tenantId.parse(ulid());
    await runInDurableObject(directory(), (_i, state) => {
      const past = new Date(Date.now() - 60_000).toISOString();
      state.storage.sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
         INSERT INTO _substrat_dependent_erasures (tenant_id, subject_id, scope_id, vertical, attempts, next_at, last_error, first_at)
         SELECT ?, 'crowd-' || i, ?, 'notes', 1, ?, 'away', ? FROM n`,
        DEPENDENT_ERASURE_PASS_MAX + 1, crowd, scopeId.parse(ulid()), past, past,
      );
    });
    const before = Date.now();
    await fire(crowd, { CONTROL_PLANE: throwing('claimDependentErasure') });
    expect(((await itemOf(crowd)).row?.nextAt ?? 0) - before).toBeGreaterThanOrEqual(55_000);
    // Its rows are still due and would fill the pass's batch in the next test, which then reaches only them.
    await runInDurableObject(directory(), (_i, state) => void state.storage.sql.exec('DELETE FROM _substrat_dependent_erasures WHERE tenant_id = ?', crowd));
  });

  it('is armed by the pass for a door row it meets, which the pass still tries once; an idle tenant gets no item, and an empty run writes only its reads', async () => {
    const met = tenantId.parse(ulid());
    const idle = tenantId.parse(ulid());
    for (const id of [met, idle]) await host().admin.createTenant(actor, { id, slug: `dep-due-${id.toLowerCase()}`, name: 'Due' });
    // A door's row the directory wrote with no arm, past due, as a version before the item left it (or an arm lost).
    await runInDurableObject(directory(), (_i, state) => {
      const past = new Date(Date.now() - 60_000).toISOString();
      state.storage.sql.exec(
        `INSERT INTO _substrat_dependent_erasures (tenant_id, subject_id, scope_id, vertical, attempts, next_at, last_error, first_at)
         VALUES (?, 'bea', ?, 'notes', 1, ?, 'away', ?)`,
        met, scopeId.parse(ulid()), past, past,
      );
    });
    const handed: [string, TenantDueItem][] = [];
    const capture = {
      idFromName: (name: string) => name,
      get: () => ({
        ensure: async (to: string, items: TenantDueItem[]) => {
          for (const i of items) if (i.kind === 'erasures') handed.push([to, i]);
          return { held: 0, started: items.length, overdue: 0 };
        },
      }),
    };
    await worker.scheduled({} as ScheduledController, { ...env, ...reach, TENANT_DUE_WORK: capture } as never);
    expect(handed.filter(([to]) => to === met || to === idle)).toEqual([[met, { kind: 'erasures', unit: met, dueAt: expect.any(Number) }]]);
    // Its scope is not in the directory, so the door is not reached: one try on, and not due again this pass.
    const [row] = await doorsOf(met);
    expect(row).toMatchObject({ subjectId: 'bea', attempts: 2 });
    expect(Date.parse(row!.nextAt)).toBeGreaterThan(Date.now());

    // The item for a tenant with nothing owed: its reads' access rows only, and it is gone with its alarm.
    const empty = await rowsBy(() => fire(idle));
    expect(empty, `per table: ${JSON.stringify(empty)}`).toEqual({ read: { _substrat_dependent_erasures: 1, _substrat_owed_erasures: 2, route_read_model_outbox: 6 }, written: { _substrat_access_log: 9 } });
    expect(await itemOf(idle)).toEqual({ row: undefined, alarm: null });

    // A pass with nothing due: each erasure ledger is read once through its `next_at` index, as before this item, and
    // written not at all, and no tenant is handed the item. An idle tenant holds no item, so nothing wakes for it.
    handed.length = 0;
    const ledgers = (per: Record<string, number>) =>
      Object.fromEntries(Object.entries(per).filter(([t]) => t === '_substrat_dependent_erasures' || t === '_substrat_owed_erasures'));
    const idlePass = await rowsBy(() => worker.scheduled({} as ScheduledController, { ...env, ...reach, TENANT_DUE_WORK: capture } as never));
    expect({ read: ledgers(idlePass.read), written: ledgers(idlePass.written) }, `per table: ${JSON.stringify(idlePass)}`).toEqual({ read: { _substrat_dependent_erasures: 2, _substrat_owed_erasures: 2 }, written: {} });
    expect(handed).toEqual([]);
  });
});
