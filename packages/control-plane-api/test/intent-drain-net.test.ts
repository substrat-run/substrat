/**
 * K-69 (#3540), the intent drain's net, first part (`src/intent-drain-net.ts`): the setting, the note one
 * drain asks the tenant due index for, how a drain object sends it, and the pass's comparison. The drains
 * here run the real drain engine over a journal held in memory, as `scope-wake.test.ts` in the control
 * plane does; the index and the drain object's storage stand in, and count what they are asked to write.
 */
import { describe, expect, it } from 'vitest';
import { platformRequestId, principalId, scopeId, tenantId, type PlatformRequest } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import {
  drainScopePlatformRequests,
  intentDrainNetCompare,
  intentDrainNetOf,
  intentDrainNetOn,
  intentDrainNetSelects,
  walkedWakeOf,
  noteScopeDue,
  SCOPE_DUE_NOTED_KEY,
  scopeDueOf,
  scopeDueLate,
  SCOPE_DUE_UNSETTLEABLE_AT,
  scopeScriptKey,
  unreachedRowFate,
  type PlatformRequestHandler,
  type ScopeDueIndex,
  type ScopeDueRef,
  type ScopeDueStore,
  type ScopeDueWalked,
} from '../src/index.js';

describe('INTENT_DRAIN_NET', () => {
  it('selects with compare or on, refuses anything malformed, and selects none unset', () => {
    expect(intentDrainNetOf(undefined)).toEqual({ state: 'none' });
    expect(intentDrainNetOf('  ')).toEqual({ state: 'none' });
    expect(intentDrainNetOf('compare:all')).toEqual({ state: 'selected', mode: 'compare', apps: 'all' });
    const named = intentDrainNetOf('compare: acme/todo, ticket0');
    expect(named).toMatchObject({ state: 'selected', mode: 'compare' });
    expect(intentDrainNetSelects(named, 'ticket0')).toBe(true);
    expect(intentDrainNetSelects(named, 'manyfold')).toBe(false);
    expect(intentDrainNetSelects(named, null)).toBe(false);
    expect(intentDrainNetOn(named, 'ticket0')).toBe(false);
    // `on` notes as `compare` does, and asks only the scopes the index lists, for the apps it names.
    const on = intentDrainNetOf('on: ticket0');
    expect(on).toMatchObject({ state: 'selected', mode: 'on' });
    expect([intentDrainNetSelects(on, 'ticket0'), intentDrainNetOn(on, 'ticket0'), intentDrainNetOn(on, 'manyfold')]).toEqual([true, true, false]);
    // The switch's own words where the apps go are refused, as `VERTICAL_SWEEP_NET` refuses its own. `off` has no apps
    // and selects nothing, as it did before `on` existed.
    for (const bad of ['off', 'compare', 'all', 'compare:', 'on:', 'compare:compare', 'compare:on', 'on:off', 'compare:off', 'compare:acme/todo, on', 'off:all', 'compare:Not An App', 42]) {
      expect(intentDrainNetOf(bad), String(bad)).toMatchObject({ state: 'refused' });
    }
    // `on` names apps: `all` would leave an app whose version may note nothing. `compare:all` stays.
    expect(intentDrainNetOf('on:all')).toEqual({ state: 'refused', reason: expect.stringContaining('`on:all` is refused') });
    expect(intentDrainNetOf('compare:all')).toMatchObject({ state: 'selected', mode: 'compare', apps: 'all' });
  });
});

/** A scope's journal in memory, drained by the real engine. */
function journal() {
  const rows = new Map<string, PlatformRequest>();
  let failing = new Set<string>();
  const ctx = {
    tenantId: tenantId.parse(ulid()),
    scopeId: scopeId.parse(ulid()),
    vertical: 'todo',
    scope: { kind: 'app', forkedFrom: null },
    lifecycle: { scope: 'active', tenant: 'active' } as const,
  };
  const client = {
    listPlatformRequests: async () => [...rows.values()].filter((r) => r.status === 'pending'),
    settlePlatformRequest: async (_t: unknown, _s: unknown, id: string, outcome: { status: 'done' | 'failed' | 'pending' }) => {
      const row = rows.get(id)!;
      rows.set(id, { ...row, status: outcome.status, attempts: row.attempts + 1 });
    },
  };
  const handler: PlatformRequestHandler = async (_ctx, r) => (failing.has(r.id) ? { status: 'pending', error: 'try again' } : { status: 'done', result: null });
  return {
    ctx,
    add(at: string, opts?: { fails?: boolean }) {
      const id = platformRequestId.parse(ulid());
      rows.set(id, {
        id, kind: 'demo', payload: {}, requestedBy: principalId.parse(ulid()), impersonation: null, status: 'pending',
        attempts: 0, lastError: null, failure: null, result: null, requestedAt: at as never, settledAt: null,
      });
      if (opts?.fails) failing.add(id);
      return id;
    },
    heal() {
      failing = new Set();
    },
    drain: (reportOldest = true) => drainScopePlatformRequests(client as never, ctx, { demo: handler }, { reportOldest }),
  };
}

/** The drain object's storage and the index, counting every write either is asked for. */
function world(opts?: { indexFails?: number; answer?: 'stale' | 'refused'; hang?: boolean }) {
  const kept = new Map<string, unknown>();
  const counts = { storageWrites: 0, indexCalls: 0 };
  const rows = new Map<string, { oldestAt: number; script: string }>();
  let fails = opts?.indexFails ?? 0;
  const store: ScopeDueStore = {
    get: async <T>(key: string) => kept.get(key) as T | undefined,
    put: async <T>(key: string, value: T) => {
      counts.storageWrites += 1;
      kept.set(key, value);
    },
    delete: async (key: string) => {
      counts.storageWrites += 1;
      return kept.delete(key);
    },
  };
  const index: ScopeDueIndex = {
    noteScope: async (ref, _stamp, oldestAt) => {
      counts.indexCalls += 1;
      if (opts?.hang) return new Promise<never>(() => {});
      if (fails > 0) {
        fails -= 1;
        throw new Error('the answer was lost');
      }
      if (opts?.answer) return opts.answer;
      if (oldestAt === null) {
        rows.delete(ref.scopeId);
        return 'cleared';
      }
      rows.set(ref.scopeId, { oldestAt, script: ref.script });
      return 'kept';
    },
  };
  return { store, index, counts, rows, kept };
}

describe('the note one drain asks for', () => {
  it('is the oldest still pending among what it listed, null when it left none, and unknown when it cannot tell', async () => {
    const j = journal();
    j.add('2026-12-26T08:00:00.000Z', { fails: true });
    j.add('2026-12-26T09:00:00.000Z');
    const first = await j.drain();
    expect(first.oldestListedAt).toBe('2026-12-26T08:00:00.000Z');
    expect(first.oldestPendingAt).toBe('2026-12-26T08:00:00.000Z');
    expect(scopeDueOf(first)).toBe(Date.parse('2026-12-26T08:00:00.000Z'));
    j.heal();
    const second = await j.drain();
    expect(second.oldestPendingAt).toBeUndefined();
    expect(scopeDueOf(second)).toBeNull();
    // Not asked for, the report is what it was, with a row left pending.
    j.add('2026-12-26T10:00:00.000Z', { fails: true });
    expect(await j.drain(false)).toEqual({ drained: 1, done: 0, failed: 0, pending: 1 });
    expect(scopeDueOf({ pending: 0, unreachable: true })).toBeUndefined();
    expect(scopeDueOf({ pending: 0, more: true })).toBeUndefined();
    expect(scopeDueOf({ pending: 1 })).toBeUndefined();
  });

  it('notes a scope holding an unsettleable intent as due since ever, so a net that asks only listed scopes still reports it', () => {
    expect(scopeDueOf({ pending: 0, unsettleable: { count: 1 } })).toBe(SCOPE_DUE_UNSETTLEABLE_AT);
    expect(scopeDueOf({ pending: 1, oldestPendingAt: '2026-12-26T08:00:00.000Z', unsettleable: { count: 1 } })).toBe(SCOPE_DUE_UNSETTLEABLE_AT);
  });

  it('sees a miss from the scope’s side: an intent past the grace that its last note did not cover', async () => {
    const HOLD = Date.parse('2026-12-26T09:00:00.000Z');
    const at = (iso: string) => Date.parse(iso);
    const store = (noted?: number) => ({
      get: async <T>(k: string) => (k === SCOPE_DUE_NOTED_KEY && noted !== undefined ? ({ oldestAt: noted, script: 's|v1' } as T) : undefined),
    });
    // No note: the index never listed it.
    expect(await scopeDueLate(store(), '2026-12-26T07:00:00.000Z', HOLD)).toEqual({ listedAt: at('2026-12-26T07:00:00.000Z'), indexedAt: 'absent' });
    // A note for a later intent: the index listed it later than it was due.
    expect(await scopeDueLate(store(at('2026-12-26T08:00:00.000Z')), '2026-12-26T07:00:00.000Z', HOLD))
      .toEqual({ listedAt: at('2026-12-26T07:00:00.000Z'), indexedAt: at('2026-12-26T08:00:00.000Z') });
    // Covered by its note, young, or nothing listed: not late.
    expect(await scopeDueLate(store(at('2026-12-26T07:00:00.000Z')), '2026-12-26T07:00:00.000Z', HOLD)).toBeNull();
    expect(await scopeDueLate(store(), '2026-12-26T09:30:00.000Z', HOLD)).toBeNull();
    expect(await scopeDueLate(store(), undefined, HOLD)).toBeNull();
  });

  it('names the script by serving ref and bound version, so a move changes it', () => {
    expect(scopeScriptKey({ servingRef: 'serve-a', verticalVersionId: 'v1' })).toBe('serve-a|v1');
    expect(scopeScriptKey({ servingRef: null, verticalVersionId: 'v1' })).toBe('|v1');
    expect(scopeScriptKey({ servingRef: 'serve-b', verticalVersionId: 'v1' })).not.toBe(scopeScriptKey({ servingRef: 'serve-a', verticalVersionId: 'v1' }));
  });
});

describe('the drain object’s note', () => {
  const ref = (): ScopeDueRef => ({ tenantId: ulid(), scopeId: ulid(), script: 'serve-a|v1' });

  it('writes nothing, to the index or to its own storage, over ten healthy episodes that drain to empty', async () => {
    const w = world();
    const j = journal();
    const r = ref();
    for (let episode = 0; episode < 10; episode++) {
      j.add(new Date(Date.parse('2026-12-26T10:00:00.000Z') + episode * 60_000).toISOString());
      j.add(new Date(Date.parse('2026-12-26T10:00:30.000Z') + episode * 60_000).toISOString());
      const due = scopeDueOf(await j.drain());
      expect(due).toBeNull();
      expect(await noteScopeDue(w.store, w.index, r, due!)).toBe('unchanged');
    }
    expect(w.counts).toEqual({ storageWrites: 0, indexCalls: 0 });
  });

  it('remembers a note only after the index answered: a lost answer is sent again by the next drain', async () => {
    const w = world({ indexFails: 1 });
    const r = ref();
    const at = Date.parse('2026-12-26T08:00:00.000Z');
    await expect(noteScopeDue(w.store, w.index, r, at)).rejects.toThrow('the answer was lost');
    expect(w.kept.has(SCOPE_DUE_NOTED_KEY)).toBe(false);
    expect(await noteScopeDue(w.store, w.index, r, at)).toBe('noted');
    expect(w.rows.get(r.scopeId)).toEqual({ oldestAt: at, script: r.script });
    // The same note again is not sent.
    expect(await noteScopeDue(w.store, w.index, r, at)).toBe('unchanged');
    expect(w.counts.indexCalls).toBe(2);
    // The clear is the same: lost, then sent again, and the row goes.
    const lossy = world({ indexFails: 1 });
    lossy.kept.set(SCOPE_DUE_NOTED_KEY, w.kept.get(SCOPE_DUE_NOTED_KEY));
    lossy.rows.set(r.scopeId, { oldestAt: at, script: r.script });
    await expect(noteScopeDue(lossy.store, lossy.index, r, null)).rejects.toThrow();
    expect(lossy.kept.has(SCOPE_DUE_NOTED_KEY)).toBe(true);
    expect(await noteScopeDue(lossy.store, lossy.index, r, null)).toBe('cleared');
    expect(lossy.rows.has(r.scopeId)).toBe(false);
    expect(lossy.kept.has(SCOPE_DUE_NOTED_KEY)).toBe(false);
  });

  it('sends a note again when the script changed, sends notes one at a time in order, and a forced one whatever it remembers', async () => {
    const w = world();
    const r = ref();
    const at = Date.parse('2026-12-26T08:00:00.000Z');
    // Two notes asked at once arrive in order: the clear is the last word.
    await Promise.all([noteScopeDue(w.store, w.index, r, at), noteScopeDue(w.store, w.index, r, null)]);
    expect(w.rows.has(r.scopeId)).toBe(false);
    await noteScopeDue(w.store, w.index, r, at);
    expect(await noteScopeDue(w.store, w.index, { ...r, script: 'serve-b|v1' }, at)).toBe('noted');
    expect(w.rows.get(r.scopeId)?.script).toBe('serve-b|v1');
    const calls = w.counts.indexCalls;
    expect(await noteScopeDue(w.store, w.index, { ...r, script: 'serve-b|v1' }, at, { force: true })).toBe('noted');
    expect(w.counts.indexCalls).toBe(calls + 1);
  });

  it('forgets a note a later stamp holds the row against, and counts an index that does not answer in time as lost', async () => {
    const r = ref();
    const at = Date.parse('2026-12-26T08:00:00.000Z');
    const stale = world({ answer: 'stale' });
    stale.kept.set(SCOPE_DUE_NOTED_KEY, { oldestAt: at - 60_000, script: r.script });
    expect(await noteScopeDue(stale.store, stale.index, r, at)).toBe('stale');
    // Nothing remembered, so the next drain sends the note again.
    expect(stale.kept.has(SCOPE_DUE_NOTED_KEY)).toBe(false);
    const hung = world({ hang: true });
    await expect(noteScopeDue(hung.store, hung.index, r, at, { timeoutMs: 5 })).rejects.toThrow('did not answer within 5 ms');
    expect(hung.kept.has(SCOPE_DUE_NOTED_KEY)).toBe(false);
  });

  it('does not remember a note the index refused, and sends it again; what the index still holds stays remembered', async () => {
    const r = ref();
    const at = Date.parse('2026-12-26T08:00:00.000Z');
    const full = world({ answer: 'refused' });
    expect(await noteScopeDue(full.store, full.index, r, at)).toBe('refused');
    expect(full.kept.has(SCOPE_DUE_NOTED_KEY)).toBe(false);
    expect(await noteScopeDue(full.store, full.index, r, at)).toBe('refused');
    expect(full.counts.indexCalls).toBe(2);
    // An earlier note the index holds: a later one and a clear are refused, and it is still what the index holds.
    full.kept.set(SCOPE_DUE_NOTED_KEY, { oldestAt: at, script: r.script });
    for (const due of [at + 1, null]) expect(await noteScopeDue(full.store, full.index, r, due)).toBe('refused');
    expect(full.kept.get(SCOPE_DUE_NOTED_KEY)).toEqual({ oldestAt: at, script: r.script });
    // That same note, forced and refused, is not remembered either.
    expect(await noteScopeDue(full.store, full.index, r, at, { force: true })).toBe('refused');
    expect(full.kept.has(SCOPE_DUE_NOTED_KEY)).toBe(false);
  });

  it('sends a clear decided from a read under that read’s stamp and oldest, and one a newer note holds against leaves the newer note remembered', async () => {
    const r = ref();
    const at = Date.parse('2026-12-26T08:00:00.000Z');
    const sent: [number, number | undefined][] = [];
    const held = world({ answer: 'stale' });
    const index: ScopeDueIndex = { noteScope: async (ref, stamp, oldestAt, readOldestAt) => (sent.push([stamp, readOldestAt]), held.index.noteScope(ref, stamp, oldestAt)) };
    held.kept.set(SCOPE_DUE_NOTED_KEY, { oldestAt: at, script: r.script });
    expect(await noteScopeDue(held.store, index, r, null, { force: true, decidedAt: 1234, now: () => 9999 })).toBe('stale');
    // With the read's oldest too: it goes beside the stamp, so a same-millisecond note holding another oldest stays.
    expect(await noteScopeDue(held.store, index, r, null, { force: true, decidedAt: 1234, decidedOldestAt: at - 5, now: () => 9999 })).toBe('stale');
    expect(sent).toEqual([[1234, undefined], [1234, at - 5]]);
    expect(held.kept.get(SCOPE_DUE_NOTED_KEY)).toEqual({ oldestAt: at, script: r.script });
  });
});

describe('a row the walk did not reach', () => {
  it('is cleared when its scope is gone, not active or moved, or of an app no longer selected, and kept otherwise', () => {
    const net = intentDrainNetOf('compare:acme/crm');
    const row = { script: 'serve-a|v1' };
    const scope = { status: 'active', vertical: 'acme/crm', servingRef: 'serve-a', verticalVersionId: 'v1' };
    expect(unreachedRowFate(scope, row, net)).toBe('keep');
    expect(unreachedRowFate(null, row, net)).toBe('gone');
    expect(unreachedRowFate({ ...scope, status: 'archived' }, row, net)).toBe('gone');
    expect(unreachedRowFate({ ...scope, status: 'suspended' }, row, net)).toBe('gone');
    expect(unreachedRowFate({ ...scope, servingRef: 'serve-b' }, row, net)).toBe('gone');
    expect(unreachedRowFate({ ...scope, verticalVersionId: 'v2' }, row, net)).toBe('gone');
    expect(unreachedRowFate({ ...scope, vertical: 'acme/other' }, row, net)).toBe('deselected');
    expect(unreachedRowFate(scope, row, intentDrainNetOf(undefined))).toBe('deselected');
  });
});

describe('the pass’s comparison', () => {
  const HOLD = Date.parse('2026-12-26T09:00:00.000Z');
  const row = (scopeId: string, at: string, script = 's|v1') => ({ scopeId, tenantId: 't', script, oldestAt: Date.parse(at) });
  const walked = (over: Partial<ScopeDueWalked>): ScopeDueWalked => ({ tenantId: 't', script: 's|v1', due: null, ...over });
  const wakeOf = (report: { unwoken?: number; overdue?: number }) => ((wake) => (wake ? { wake } : {}))(walkedWakeOf(report));

  it('counts what the index would have missed, rows the walk found empty or changed, and the scopes it did not reach', () => {
    const walk = new Map<string, ScopeDueWalked>([
      // Indexed, and the walk found it as the row says: nothing to do.
      ['held', walked({ oldestListedAt: '2026-12-26T07:00:00.000Z', due: Date.parse('2026-12-26T07:00:00.000Z') })],
      // Indexed, and the walk drained it to empty: the row is stale.
      ['emptied', walked({ oldestListedAt: '2026-12-26T06:00:00.000Z', due: null })],
      // Indexed, and served by another script now.
      ['moved', walked({ script: 's2|v1', oldestListedAt: '2026-12-26T05:00:00.000Z', due: Date.parse('2026-12-26T05:00:00.000Z') })],
      // Old work, and no row: missed. Why, from the pass's check of the drain (`walkedWakeOf`): no check ran; the
      // scope's own wake never asked about it; its wake asked and it is still pending.
      ['missed', walked({ oldestListedAt: '2026-12-26T04:00:00.000Z', due: null, ...wakeOf({}) })],
      ['unwoken', walked({ oldestListedAt: '2026-12-26T04:10:00.000Z', due: null, ...wakeOf({ unwoken: 1, overdue: 1 }) })],
      ['woke', walked({ oldestListedAt: '2026-12-26T04:20:00.000Z', due: Date.parse('2026-12-26T04:20:00.000Z'), ...wakeOf({ overdue: 1 }) })],
      // Young work, no row: nothing an index-driven net owes yet.
      ['young', walked({ oldestListedAt: '2026-12-26T09:30:00.000Z', due: Date.parse('2026-12-26T09:30:00.000Z') })],
      ['idle', walked({})],
    ]);
    const cmp = intentDrainNetCompare({
      rows: [row('moved', '2026-12-26T05:00:00.000Z'), row('emptied', '2026-12-26T06:00:00.000Z'), row('held', '2026-12-26T07:00:00.000Z'), row('gone', '2026-12-26T08:00:00.000Z')],
      capped: false,
      holdFromMs: HOLD,
      walk,
    });
    expect(cmp.line).toEqual({
      mode: 'compare', rows: 4, capped: false, woke: 8, missed: 3, missedScopes: ['missed', 'unwoken', 'woke'],
      missedWhy: { unchecked: 1, unwoken: 1, woke: 1 }, beyondCap: 0, staleRows: 1, outdated: 1, unreached: 1,
    });
    expect(cmp.missed).toEqual([
      { tenantId: 't', scopeId: 'missed', oldestAt: Date.parse('2026-12-26T04:00:00.000Z'), why: 'unchecked' },
      { tenantId: 't', scopeId: 'unwoken', oldestAt: Date.parse('2026-12-26T04:10:00.000Z'), why: 'unwoken' },
      { tenantId: 't', scopeId: 'woke', oldestAt: Date.parse('2026-12-26T04:20:00.000Z'), why: 'woke' },
    ]);
    expect(cmp.forward).toEqual([
      { ref: { tenantId: 't', scopeId: 'moved', script: 's2|v1' }, oldestAt: Date.parse('2026-12-26T05:00:00.000Z') },
      { ref: { tenantId: 't', scopeId: 'emptied', script: 's|v1' }, oldestAt: null },
    ]);
    expect(cmp.check.map((r) => r.scopeId)).toEqual(['gone']);
  });

  it('a scope holding only an unsettleable intent is neither outdated nor missed, listed at 0 or not yet listed', () => {
    // What the walk's drain reports for it: nothing it could read a time from, and the row it cannot settle.
    const stuck = walked({ due: scopeDueOf({ pending: 0, unsettleable: { count: 1 } }) });
    expect(stuck.due).toBe(SCOPE_DUE_UNSETTLEABLE_AT);
    for (const rows of [[row('stuck', new Date(SCOPE_DUE_UNSETTLEABLE_AT).toISOString())], []]) {
      const cmp = intentDrainNetCompare({ rows, capped: false, holdFromMs: HOLD, walk: new Map([['stuck', stuck]]) });
      expect(cmp.line).toMatchObject({ missed: 0, outdated: 0, staleRows: 0, unreached: 0 });
      expect(cmp.forward).toEqual([]);
    }
  });

  it('says when its read stopped at the cap, and does not call a scope newer than the last row it took missed', () => {
    const walk = new Map<string, ScopeDueWalked>([
      ['older', walked({ oldestListedAt: '2026-12-26T03:00:00.000Z' })],
      ['newer', walked({ oldestListedAt: '2026-12-26T08:30:00.000Z' })],
    ]);
    const cmp = intentDrainNetCompare({ rows: [row('a', '2026-12-26T05:00:00.000Z')], capped: true, holdFromMs: HOLD, walk });
    expect(cmp.line).toMatchObject({ capped: true, missed: 1, missedScopes: ['older'], beyondCap: 1, unreached: 1 });
  });
});
