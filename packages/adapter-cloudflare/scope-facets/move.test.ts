/**
 * Spike (scope-facets.md §6 steps 4-6, target-architecture §7 "Data into facets"): the order a move
 * of an existing scope into a supervisor, and its rollback, would take, run once in local workerd.
 *
 * Two namespaces in one script stand in for the per-scope record of which class serves a scope
 * (§6 step 3, not built): `LEGACY_SCOPE` is the object form (`defineScopeDO`), `SCOPE` the
 * supervisor. The same scope id names an object in each, so "a supervisor object of its own" is the
 * same scope id under the other class. The copy is the platform's own paged copy with a capture
 * (#2450), driven through `CloudflareScopeHost` as the control plane drives a carry.
 *
 * Spike code: every claim of the order is an `expect.soft`, and every observation is logged as one
 * JSON line (`MOVE-SPIKE`), so a single run reports every step even where one breaks. Run with
 * `--silent=false --disableConsoleIntercept` to see the lines.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeDumpTable, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { SUPERVISOR_MARKER_TABLE } from '../src/scope-facets.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());

const hostOver = (ns: DurableObjectNamespace) => {
  const h = new CloudflareScopeHost({ scope: ns, permissions });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
/** The object form: where every scope lives today. */
const legacy = hostOver(e.LEGACY_SCOPE);
/** The supervisor: where a moved scope goes. */
const supervised = hostOver(e.SCOPE);

const log = (step: string, obs: unknown) => console.log(`MOVE-SPIKE ${JSON.stringify({ step, obs })}`);

async function attempt<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) };
  }
}

const invoke = async (h: CloudflareScopeHost, t: TenantId, s: ScopeId, op: string, input: unknown) =>
  (await h.getScope(owner, t, s)).invoke(op, input);

/** Per-table row counts, and the newest outbox id: the check §6 step 4 names. */
function shape(dump: ScopeDumpTable[]) {
  const counts = Object.fromEntries(dump.map((t) => [t.name, t.rows.length]));
  const outbox = dump.find((t) => t.name === '_substrat_outbox');
  const idAt = outbox ? outbox.columns.indexOf('id') : -1;
  const ids = outbox && idAt >= 0 ? outbox.rows.map((r) => String(r[idAt])).sort() : [];
  const req = dump.find((t) => t.name === '_substrat_platform_requests');
  const st = req ? req.columns.indexOf('status') : -1;
  const intents = req && st >= 0 ? req.rows.map((r) => String(r[st])) : [];
  return { counts, newestOutbox: ids.at(-1) ?? null, intents };
}

function diff(a: Record<string, number>, b: Record<string, number>) {
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return names.filter((n) => a[n] !== b[n]).map((n) => ({ table: n, from: a[n] ?? null, to: b[n] ?? null }));
}

/** Both sides of one scope id: the object form's alarm and tables, the supervisor's alarm, tables and record. */
async function sides(s: ScopeId) {
  const at = (ns: DurableObjectNamespace) =>
    runInDurableObject(ns.get(ns.idFromName(s)), async (_i, state) => {
      const tables = (state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table'`).toArray() as { name: string }[])
        .map((r) => r.name)
        .filter((n) => !n.startsWith('_cf_'));
      const record = tables.includes(SUPERVISOR_MARKER_TABLE)
        ? Object.fromEntries(
            (state.storage.sql.exec(`SELECT key, value FROM ${SUPERVISOR_MARKER_TABLE}`).toArray() as { key: string; value: string }[]).map((r) => [
              r.key,
              r.value,
            ]),
          )
        : null;
      return { alarm: await state.storage.getAlarm(), tableCount: tables.length, record };
    });
  return { legacy: await attempt(() => at(e.LEGACY_SCOPE)), supervisor: await attempt(() => at(e.SCOPE)) };
}

/**
 * The paged copy with a capture (#2450): pages from `from`, staged into `to` under the same scope id,
 * `meanwhile` run between the pages and the catch-up, then the load from the stage.
 */
async function copy(from: CloudflareScopeHost, to: CloudflareScopeHost, t: TenantId, s: ScopeId, meanwhile?: () => Promise<void>) {
  const copyId = ulid();
  const stageId = ulid();
  let seq = 0;
  let cursor: string | null = null;
  const pages: { captured: boolean; revision: string | null; loadStamp: string | null }[] = [];
  do {
    const page = await from.exportScopePageLocal(s, cursor, { capture: copyId, stamp: true });
    pages.push({ captured: page.captured === true, revision: page.revision, loadStamp: page.loadStamp });
    await to.stageScopePageLocal(s, stageId, seq++, page.tables);
    cursor = page.next;
  } while (cursor !== null && seq < 50);
  if (meanwhile) await meanwhile();
  let final = false;
  let revision: string | null = null;
  let batches = 0;
  for (; !final && batches < 20; batches++) {
    const changes = await from.exportScopeChangesLocal(s, copyId, batches);
    await to.stageScopeChangesLocal(s, stageId, seq++, changes.tables);
    final = changes.final;
    revision = changes.revision;
  }
  const load = await attempt(() =>
    to.restoreStagedScopeLocal(s, stageId, { tenantId: t, sourceScopeId: s, exact: true, roles: ROLES }),
  );
  return { pages, batches, final, revision, loadStamp: pages[0]?.loadStamp ?? null, load };
}

/** An object-form scope with three notes and one pending platform intent: a scope as it runs today. */
async function existingScope() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await legacy.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  for (const noteId of ['a', 'b']) await invoke(legacy, t, s, 'facets/touch', { noteId });
  const intent = await attempt(() => invoke(legacy, t, s, 'facets/request', { slug: 'sibling' }));
  return { t, s, intent };
}

/** §6 steps 4-5 up to the route move: copy into the supervisor, a write landing mid-copy, then the check. */
async function moveIn() {
  const w = await existingScope();
  const before = await sides(w.s);
  const copied = await copy(legacy, supervised, w.t, w.s, async () => {
    await invoke(legacy, w.t, w.s, 'facets/touch', { noteId: 'mid-copy' });
  });
  const from = shape(await legacy.exportScopeLocal(w.s));
  const to = shape(await supervised.exportScopeLocal(w.s));
  return { ...w, before, copied, from, to, check: { diff: diff(from.counts, to.counts), outbox: [from.newestOutbox, to.newestOutbox] } };
}

describe('spike: §6 move and rollback order, in local workerd', () => {
  it('step 4: copies an object-form scope into a supervisor of its own, and the check passes', async () => {
    const m = await moveIn();
    const after = await sides(m.s);
    const read = await attempt(() => invoke(supervised, m.t, m.s, 'facets/count', {}));
    const write = await attempt(() => invoke(supervised, m.t, m.s, 'facets/touch', { noteId: 'after-move' }));
    const afterWrite = await sides(m.s);
    log('step-4', {
      intent: m.intent.ok ? 'requested' : m.intent,
      before: m.before,
      copy: { pages: m.copied.pages, batches: m.copied.batches, final: m.copied.final, load: m.copied.load },
      check: m.check,
      intents: { legacy: m.from.intents, supervised: m.to.intents },
      after,
      read,
      write,
      afterWrite,
    });
    expect.soft(m.copied.pages.every((p) => p.captured), 'the object form holds a capture').toBe(true);
    expect.soft(m.copied.load.ok, `the load into the facet lands: ${JSON.stringify(m.copied.load)}`).toBe(true);
    expect.soft(m.check.diff, 'row counts agree table by table').toEqual([]);
    expect.soft(m.check.outbox[0], 'the newest outbox id agrees').toBe(m.check.outbox[1]);
    expect.soft(read, 'the moved scope reads its rows in the facet').toEqual({ ok: true, value: 3 });
    expect.soft(write.ok, 'the moved scope takes a write').toBe(true);
    expect.soft(after.supervisor.ok && after.supervisor.value.tableCount, 'the supervisor holds only its marker').toBe(1);
  });

  it('step 5: the old object is kept read-only until the wave is accepted', async () => {
    const m = await moveIn();
    // The route has moved (the test now addresses SCOPE); a stale caller still reaches the old object.
    const stale = await attempt(() => invoke(legacy, m.t, m.s, 'facets/touch', { noteId: 'stale-write' }));
    const recheck = diff(shape(await legacy.exportScopeLocal(m.s)).counts, shape(await supervised.exportScopeLocal(m.s)).counts);
    const kept = await sides(m.s);
    // The one read-only state a scope object has: the carry's tombstone (#1722). First fenced on the
    // revision the copy's last batch read, then as a carry with no revision would run it.
    const carriedAway = { to: 'supervised', at: new Date().toISOString() };
    const fenced = await attempt(() => legacy.wipeCarriedLocal(m.s, m.copied.loadStamp, carriedAway, { expectRevision: m.copied.revision }));
    const plain = await attempt(() => legacy.wipeCarriedLocal(m.s, m.copied.loadStamp, carriedAway));
    const afterWipe = await attempt(() => invoke(legacy, m.t, m.s, 'facets/touch', { noteId: 'after-wipe' }));
    const tombstone = await attempt(async () => shape(await legacy.exportScopeLocal(m.s)).counts);
    const wiped = await sides(m.s);
    log('step-5', { stale, recheck, kept, wipe: { fenced, plain }, afterWipe, tombstone, wiped });
    expect.soft(stale.ok, 'a write to the kept object is refused').toBe(false);
    expect.soft(recheck, 'the kept object still agrees with the moved one').toEqual([]);
    expect.soft(kept.legacy.ok && kept.legacy.value.alarm, 'the kept object has no wake of its own left').toBeNull();
    expect.soft(afterWipe.ok, 'a tombstoned object refuses a write').toBe(false);
  });

  it('step 6: rolls a moved scope back by the same copy run the other way', async () => {
    const m = await moveIn();
    await invoke(supervised, m.t, m.s, 'facets/touch', { noteId: 'written-supervised' });
    // "Into a fresh scope object": the object form's id for this scope is fixed by its name.
    const sameId = e.LEGACY_SCOPE.idFromName(m.s).equals(e.LEGACY_SCOPE.idFromName(m.s));
    const back = await copy(supervised, legacy, m.t, m.s);
    const read = await attempt(() => invoke(legacy, m.t, m.s, 'facets/count', {}));
    const from = shape(await supervised.exportScopeLocal(m.s));
    const to = await attempt(async () => shape(await legacy.exportScopeLocal(m.s)));
    const after = await sides(m.s);
    // The supervisor's copy, now behind the route: does the same tombstone reach it through the facet?
    const wipeFacet = await attempt(() =>
      supervised.wipeCarriedLocal(m.s, back.loadStamp, { to: 'object-form', at: new Date().toISOString() }, { expectRevision: back.revision }),
    );
    const afterFacetWipe = await attempt(() => invoke(supervised, m.t, m.s, 'facets/touch', { noteId: 'after-facet-wipe' }));
    // The rollback into a tombstoned object, as a corrected order would leave it.
    const t2 = await moveIn();
    await legacy.wipeCarriedLocal(t2.s, t2.copied.loadStamp, { to: 'supervised', at: new Date().toISOString() });
    const back2 = await copy(supervised, legacy, t2.t, t2.s);
    const read2 = await attempt(() => invoke(legacy, t2.t, t2.s, 'facets/count', {}));
    log('step-6', {
      sameId,
      kept: { pages: back.pages, load: back.load, read, check: to.ok ? { diff: diff(from.counts, to.value.counts), outbox: [from.newestOutbox, to.value.newestOutbox], intents: { supervised: from.intents, legacy: to.value.intents } } : to, after },
      wipeFacet,
      afterFacetWipe,
      tombstoned: { load: back2.load, read: read2 },
    });
    expect.soft(back.load.ok, `the load back into the object form lands: ${JSON.stringify(back.load)}`).toBe(true);
    expect.soft(read, 'the rolled-back scope has the write the supervisor took').toEqual({ ok: true, value: 4 });
    expect.soft(back2.load.ok, 'a rollback into a tombstoned object lands').toBe(true);
    expect.soft(read2, 'and reads the moved rows').toEqual({ ok: true, value: 3 });
  });
});
