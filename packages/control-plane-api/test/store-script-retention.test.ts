import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { manualClock, storeAppHoldKey, ulid, withStoreAppHold } from '@substrat-run/kernel';
import {
  platformActorId,
  scopeId,
  scopeStoreCanaryScriptName,
  scopeStoreLoadedCanaryScriptName,
  scopeStoreScriptName,
  tenantId,
} from '@substrat-run/contracts';
import {
  pruneStoreScripts,
  storeScriptDeleteRefusal,
  storeScriptOwner,
  storeScriptRetentionMode,
  type StoreScriptHolds,
} from '../src/index.js';

const DAY = 86_400_000;
const drivers = [{ driver: 'graph' }];
/** The one class a store script is uploaded with. */
const STORE_OBJECT = { type: 'durable_object_namespace', name: 'SUBSTRAT_STORE', class_name: 'SubstratStoreObject' };

describe('storeScriptOwner', () => {
  it('reads the (driver, app) back from an app store script, a tenant-owned slug included', () => {
    expect([storeScriptOwner(scopeStoreScriptName('todo', 'graph'), drivers), storeScriptOwner(scopeStoreScriptName('acme/crm', 'graph'), drivers)])
      .toEqual([{ driver: 'graph', vertical: 'todo' }, { driver: 'graph', vertical: 'acme/crm' }]);
  });

  it.each([
    ['the canary', scopeStoreCanaryScriptName('graph')],
    ['the supervised canary', scopeStoreLoadedCanaryScriptName('graph')],
    ['a driver this control plane does not register', scopeStoreScriptName('todo', 'other')],
    ['a script that is not a store script', 'todo'],
    ['a name no slug maps to', 'substrat-store-graph-Todo'],
  ])('is null for %s', (_what, name) => {
    expect(storeScriptOwner(name, drivers)).toBeNull();
  });
});

it('the switch is off unless it says report or delete', () => {
  expect([undefined, '', 'on', 'DELETE', 'report', 'delete'].map(storeScriptRetentionMode)).toEqual([null, null, null, null, 'report', 'delete']);
});

describe('storeScriptDeleteRefusal: what counts as left', () => {
  const scriptName = scopeStoreScriptName('todo', 'graph');
  const now = Date.parse('2026-12-24T12:00:00Z');
  const clear: StoreScriptHolds = { vertical: { servingRef: null, servingVersionId: null, earlierMajors: [] }, scopes: [], environments: [], backups: [] };
  const quiet = { quietSince: new Date(now - 31 * DAY).toISOString() };
  const scope = { id: ulid(), tenantId: ulid(), status: 'active' as const };
  const backup = { scopeId: scope.id, capturedAt: '2026-12-01T00:00:00Z' };
  const judge = (change: Partial<Parameters<typeof storeScriptDeleteRefusal>[0]>) =>
    storeScriptDeleteRefusal({ scriptName, drivers, holds: clear, quiet, now, ...change });

  it('lets go a script nothing has held for 30 days, the app deleted or served by nobody', () => {
    expect([judge({}), judge({ holds: { ...clear, vertical: null } })]).toEqual([null, null]);
  });

  it.each([
    ['a canary script', { scriptName: scopeStoreCanaryScriptName('graph') }, 'not the store script of an app'],
    ['an app production serves', { holds: { ...clear, vertical: { servingRef: 'todo', servingVersionId: null } } }, 'production serves'],
    ['an app whose serving version is set', { holds: { ...clear, vertical: { servingVersionId: ulid() } } }, 'production serves'],
    ['an earlier major still served', { holds: { ...clear, vertical: { earlierMajors: [{ major: 1, ref: 'todo_m1', versionId: ulid(), doClasses: [], migrationTag: 'v1', supersededAt: quiet.quietSince, endsAt: quiet.quietSince }] } } }, 'earlier major'],
    ['an install', { holds: { ...clear, scopes: [scope] } }, 'is active'],
    ['a scope being provisioned or restored into', { holds: { ...clear, scopes: [{ ...scope, status: 'provisioning' as const }] } }, 'is provisioning'],
    ['a suspended install', { holds: { ...clear, scopes: [{ ...scope, status: 'suspended' as const }] } }, 'is suspended'],
    ['an archived scope, whose data is kept', { holds: { ...clear, scopes: [{ ...scope, status: 'archived' as const }] } }, 'is archived'],
    ['a scope being archived', { holds: { ...clear, scopes: [{ ...scope, status: 'archiving' as const }] } }, 'is archiving'],
    ['a named environment', { holds: { ...clear, environments: [{ name: 'production', production: true }, { name: 'staging', production: false }] } }, "environment 'staging'"],
    ['backups that cannot be read', { holds: { ...clear, backups: null } }, 'no backup store'],
    ['a backup with no end', { holds: { ...clear, backups: [backup] } }, 'has no end'],
    ['a backup whose end has not passed', { holds: { ...clear, backups: [{ ...backup, expiresAt: new Date(now + DAY).toISOString() }] } }, 'until'],
    ['a script no pass has found quiet', { quiet: null }, 'no pass has yet found it'],
    ['the retention window after the last reap', { quiet: { quietSince: new Date(now - 29 * DAY).toISOString() } }, 'less than 30 days'],
  ])('keeps it for %s', (_what, change, reason) => {
    expect(judge(change)).toContain(reason);
  });

  it('holds nothing for a reaped scope, production with no row, or a backup whose end has passed', () => {
    const left: StoreScriptHolds = {
      ...clear,
      scopes: [{ ...scope, status: 'reaped' }],
      environments: [{ name: 'production', production: true }],
      backups: [{ ...backup, expiresAt: new Date(now - DAY).toISOString() }],
    };
    expect(judge({ holds: left })).toBeNull();
  });
});

describe('the retention over the pure host', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const later = () => Date.now() + 31 * DAY;
  const noBackups = { list: async () => [] };
  let namespace: string[] = [];
  const deleteScript = vi.fn(async (name: string) => {
    namespace = namespace.filter((s) => s !== name);
    return { deleted: true };
  });
  const deps = (now: number, extra: Partial<Parameters<typeof pruneStoreScripts>[0]> = {}) => ({
    admin: host.admin, actor: staff, drivers, listScripts: async () => namespace, deleteScript, readBindings: async () => [STORE_OBJECT], backups: noBackups, now, ...extra,
  });
  const quiet = (scriptName: string) => host.admin.storeScriptQuiet(staff, { scriptName });

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-store-script-retention-'));
    host = new SqliteScopeHost({ dir });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('in report mode writes nothing and deletes nothing, and counts no canary', async () => {
    const script = scopeStoreScriptName(`gone-${ulid().toLowerCase()}`, 'graph');
    namespace = [script, scopeStoreCanaryScriptName('graph'), scopeStoreLoadedCanaryScriptName('graph')];
    const pass = await pruneStoreScripts(deps(later()), { mode: 'report', rotation: 0 });
    expect([pass.scripts, pass.quiet, pass.candidates, await quiet(script)]).toEqual([1, [{ script, since: null }], [], null]);
    expect(deleteScript).not.toHaveBeenCalled();
  });

  it.each<[string, () => Promise<readonly unknown[]>, string]>([
    ['holds another class', async () => [STORE_OBJECT, { ...STORE_OBJECT, name: 'NOTES', class_name: 'NotesDO' }], '(NotesDO)'],
    ['answers no binding', async () => [], 'could not be read'],
    ['answers without the store object', async () => [{ type: 'plain_text', name: 'A' }], 'could not be read'],
    ['cannot be read', async () => { throw new Error('upstream 503'); }, 'could not be read'],
  ])('keeps one past its window that %s, in either mode, and says why', async (_what, readBindings, reason) => {
    const script = scopeStoreScriptName(`gone-${ulid().toLowerCase()}`, 'graph');
    namespace = [script];
    await pruneStoreScripts(deps(Date.now()), { mode: 'delete', rotation: 0 });
    for (const mode of ['report', 'delete'] as const) {
      const pass = await pruneStoreScripts(deps(later(), { readBindings }), { mode, rotation: 0 });
      expect([pass.candidates, pass.deleted, pass.kept]).toEqual([[], [], [{ script, reason: expect.stringContaining(reason) }]]);
    }
    expect(deleteScript).not.toHaveBeenCalled();
  });

  it('in delete mode starts the window on its first pass, and deletes only once it has passed, with an admin row', async () => {
    const slug = `gone-${ulid().toLowerCase()}`;
    const script = scopeStoreScriptName(slug, 'graph');
    namespace = [script];
    const first = await pruneStoreScripts(deps(Date.now()), { mode: 'delete', rotation: 0 });
    const since = (await quiet(script))?.quietSince;
    const inside = await pruneStoreScripts(deps(Date.now() + 29 * DAY), { mode: 'delete', rotation: 0 });
    expect([first.deleted, inside.deleted, deleteScript.mock.calls.length]).toEqual([[], [], 0]);
    const report = await pruneStoreScripts(deps(later()), { mode: 'report', rotation: 0 });
    expect([report.candidates, deleteScript.mock.calls.length]).toEqual([[script], 0]);
    const past = await pruneStoreScripts(deps(later()), { mode: 'delete', rotation: 0 });
    expect([past.deleted, deleteScript.mock.calls.map((c) => c[0]), await quiet(script)]).toEqual([[script], [script], null]);
    const rows = await host.admin.auditLog(staff, { action: ['deleteStoreScript'] });
    expect(rows.map((r) => [r.before, r.after])).toContainEqual([{ quietSince: since }, { scriptName: script, driver: 'graph', vertical: slug }]);
    deleteScript.mockClear();
  });

  it('keeps a script while an install of its app is left, and starts its window again', async () => {
    const slug = `kept-${ulid().toLowerCase()}`;
    const script = scopeStoreScriptName(slug, 'graph');
    namespace = [script];
    await host.admin.registerVertical(staff, { slug, name: 'Kept', source: 'builtin' });
    await pruneStoreScripts(deps(Date.now()), { mode: 'delete', rotation: 0 });
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `t-${ulid().toLowerCase()}`, name: 'Tenant' });
    await host.provisionScope(staff, { tenantId: t, scopeId: scopeId.parse(ulid()), vertical: slug });
    const pass = await pruneStoreScripts(deps(later()), { mode: 'delete', rotation: 0 });
    expect([pass.deleted, pass.kept.map((k) => k.reason), await quiet(script)])
      .toEqual([[], [expect.stringMatching(/^the scope .* of tenant .* is provisioning$/)], null]);
    expect(deleteScript).not.toHaveBeenCalled();
  });

  it('keeps a script while a backup of a scope of its app can still be restored', async () => {
    const slug = `backed-${ulid().toLowerCase()}`;
    const script = scopeStoreScriptName(slug, 'graph');
    namespace = [script];
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `t-${ulid().toLowerCase()}`, name: 'Tenant' });
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    // The scope as a reaped one would read: only its backup is left.
    const scopes = (await host.admin.listScopes(staff, { vertical: slug })).map((x) => ({ ...x, status: 'reaped' as const }));
    const admin = new Proxy(host.admin, { get: (target, key) => (key === 'listScopes' ? async () => scopes : Reflect.get(target, key)) });
    const backups = { list: async () => [{ tenantId: t, scopeId: s, vertical: slug, capturedAt: '2026-12-01T00:00:00Z', size: 10, tables: 1 }] };
    await pruneStoreScripts(deps(Date.now(), { admin, backups }), { mode: 'delete', rotation: 0 });
    const pass = await pruneStoreScripts(deps(later(), { admin, backups }), { mode: 'delete', rotation: 0 });
    expect([pass.deleted, pass.kept.map((k) => k.reason)]).toEqual([[], [expect.stringContaining('has no end')]]);
  });

  it('leaves a script alone while a push, serve, rollout or rebuild holds its driver', async () => {
    const script = scopeStoreScriptName(`busy-${ulid().toLowerCase()}`, 'graph');
    namespace = [script];
    const push = ulid();
    expect(await host.admin.holdStoreDriver(staff, { driver: 'graph', holder: push, mode: 'shared', ttlMs: 60_000 })).toBe(true);
    try {
      const pass = await pruneStoreScripts(deps(later()), { mode: 'delete', rotation: 0 });
      expect([pass.busy, await quiet(script)]).toEqual([[script], null]);
    } finally {
      await host.admin.releaseStoreDriverHold(staff, { driver: 'graph', holder: push });
    }
  });

  it('records no delete when the delete fails, and keeps the window it had', async () => {
    const script = scopeStoreScriptName(`fails-${ulid().toLowerCase()}`, 'graph');
    namespace = [script];
    await pruneStoreScripts(deps(Date.now()), { mode: 'delete', rotation: 0 });
    const failing = vi.fn(async () => { throw new Error('upstream 503'); });
    const pass = await pruneStoreScripts(deps(later(), { deleteScript: failing }), { mode: 'delete', rotation: 0 });
    expect([pass.deleted, pass.failed, (await quiet(script)) !== null]).toEqual([[], [{ script, error: 'upstream 503' }], true]);
  });

  it('starts the window again when a scope of the app comes and goes between two passes', async () => {
    // Its own host on a clock it moves: the record the scope write restarts is stamped by the host.
    const clock = manualClock(new Date());
    const own = new SqliteScopeHost({ dir: mkdtempSync(join(dir, 'between-')), clock: clock.now });
    try {
      const at = () => Date.parse(clock.now());
      const slug = `between-${ulid().toLowerCase()}`;
      const script = scopeStoreScriptName(slug, 'graph');
      namespace = [script];
      const t = tenantId.parse(ulid());
      await own.admin.createTenant(staff, { id: t, slug: `t-${ulid().toLowerCase()}`, name: 'Tenant' });
      await pruneStoreScripts(deps(at(), { admin: own.admin }), { mode: 'delete', rotation: 0 });
      // Day 20: a preview provisioned and deleted outright. The directory no longer names it, so only
      // the cleared record says it was there.
      clock.advance(20 * DAY);
      const preview = scopeId.parse(ulid());
      await own.provisionScope(staff, { tenantId: t, scopeId: preview, vertical: slug, kind: 'preview' });
      await own.deleteSnapshot(staff, t, preview);
      expect(await own.admin.storeScriptQuiet(staff, { scriptName: script })).toBeNull();
      // Day 31, past the window from the first pass: the window runs from this pass instead.
      clock.advance(11 * DAY);
      const next = await pruneStoreScripts(deps(at(), { admin: own.admin }), { mode: 'delete', rotation: 0 });
      expect([next.deleted, next.quiet]).toEqual([[], [{ script, since: clock.now() }]]);
      // A reap clears it too: a record noted while the reaped scope was still unseen (a cut-over
      // tenant's row not yet drained to the directory's copy) does not survive it.
      const s = scopeId.parse(ulid());
      await own.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
      await own.admin.archiveScope(staff, t, s);
      await own.admin.noteStoreScriptQuiet(staff, { scriptName: script, driver: 'graph', vertical: slug });
      await own.admin.reapScope(staff, t, s, { force: true });
      expect(await own.admin.storeScriptQuiet(staff, { scriptName: script })).toBeNull();
      expect(deleteScript).not.toHaveBeenCalled();
    } finally {
      await own.close();
    }
  });

  it('keeps a script while a restore or another scope write of its app is in flight', async () => {
    const slug = `restoring-${ulid().toLowerCase()}`;
    const script = scopeStoreScriptName(slug, 'graph');
    namespace = [script];
    await host.admin.noteStoreScriptQuiet(staff, { scriptName: script, driver: 'graph', vertical: slug });
    // The pass runs while the write holds the app's hold, as a restore landing mid-pass does.
    const pass = await withStoreAppHold(host.admin, staff, [slug], () => pruneStoreScripts(deps(later()), { mode: 'delete', rotation: 0 }));
    expect([pass.busy, pass.deleted]).toEqual([[script], []]);
    expect(deleteScript).not.toHaveBeenCalled();
  });

  it('refuses a scope write while the retention holds its app, and writes nothing', async () => {
    const slug = `judged-${ulid().toLowerCase()}`;
    const retention = ulid();
    expect(await host.admin.holdStoreDriver(staff, { driver: storeAppHoldKey(slug), holder: retention, mode: 'exclusive', ttlMs: 60_000 })).toBe(true);
    const write = vi.fn(async () => undefined);
    try {
      await expect(withStoreAppHold(host.admin, staff, [slug], write, { tries: 2, waitMs: 1 })).rejects.toMatchObject({ code: 'conflict' });
      expect(write).not.toHaveBeenCalled();
    } finally {
      await host.admin.releaseStoreDriverHold(staff, { driver: storeAppHoldKey(slug), holder: retention });
    }
  });
});
