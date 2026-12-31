import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { scopeNotHeldRefusal, ulid } from '@substrat-run/kernel';
import { dataSubjectId, heldScopeAsks, platformActorId, scopeId, tenantId, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { ControlPlaneError, createR2BackupStore, DEV_ACTOR_HEADER, stableDeploymentRefFor, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { heldManifest } from './held-manifest.js';

/**
 * K-79 for an install a promote passed over because it was suspended or archived: it migrates once it is active
 * again, or when a person is erased from it, so its data is copied then. `calls` is what reached its app, in order.
 */
describe('a held install is copied before its data is migrated', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  /** The one migration every fixture version declares (`heldManifest`). */
  const LEDGER = [{ moduleId: 'fixture', version: '0001-fixture', appliedAt: null, durationMs: null, rowsChanged: null }];
  const NOTES: ScopeDumpTable[] = [{ name: 'notes', ddl: 'CREATE TABLE notes(body TEXT)', columns: ['body'], rows: [['kept']] }];
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const backups = createR2BackupStore(fakeBucket().bucket);
  const calls: string[] = [];
  const erased: string[] = [];
  const answer = <T>(v: T | Error): T => {
    if (v instanceof Error) throw v;
    return v;
  };
  /** What the app answers: its ledger, its tables, its dump. Null: no deployment is bound. */
  let runs: { ledger: typeof LEDGER | Error; tables: string[]; dump: ScopeDumpTable[] | Error } | null;
  const client = {
    appliedMigrations: async () => answer(runs!.ledger),
    listScopeTables: async () => runs!.tables.map((name) => ({ name, rowCount: 1, system: false })),
    exportScope: async () => (calls.push('copy'), answer(runs!.dump)),
    exportScopeStamped: async () => (calls.push('copy'), { tables: answer(runs!.dump), loadStamp: null }),
    readTombstoneTable: async () => ({ table: '_substrat_meta', columns: ['key', 'value'], rows: [] }),
    // A fork inside the app's own script, for a scope whose data may not leave its region.
    snapshotScope: async () => {
      calls.push('fork');
      return { tables: 1 };
    },
    // Keeps nobody's sign-in records.
    signInRecords: async () => ({ rows: {}, digest: '0'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] }),
    redactSubject: async (s: string) => {
      calls.push('erase');
      erased.push(s);
      return { events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [], vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } };
    },
    readSubject: async () => (calls.push('read'), { events: [], records: [], unreachedEntities: [], hookEntities: [], nextCursor: null }),
  } as unknown as VerticalClient;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-held-copy-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async () => {},
      fetchVerticalModules: async () => [{ name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' }],
      resolveVerticalRef: async () => (runs ? client : undefined),
      resolveVerticalVersion: async () => (runs ? client : undefined),
      scopeBackups: backups,
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    calls.length = 0;
    erased.length = 0;
    runs = { ledger: LEDGER, tables: ['_substrat_migrations', 'notes'], dump: NOTES };
  });

  let team: Promise<ReturnType<typeof tenantId.parse>> | undefined;
  const acme = () => (team ??= (async () => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    return t;
  })());
  const made = new Map<string, Promise<{ t: ReturnType<typeof tenantId.parse>; slug: string; version: string }>>();
  const served = (slug: string, migrations?: []) => made.get(slug) ?? made.set(slug, (async () => {
    const t = await acme();
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest({
      version: '0.1.0', entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm', permission: 'p', migration: 'g1' }, registry: { permissions: [], roles: [], entityGrants: [] }, ...(migrations ? { migrations } : {}),
    })));
    fd.set('tenant', 'acme');
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    const v = (await (await app.request(`/verticals/${slug}/deploy`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd })).json()) as { id: string; verticalSlug: string };
    const promoted = await app.request(`/verticals/${encodeURIComponent(v.verticalSlug)}/channels/prod/promote`, { method: 'POST', headers: auth, body: JSON.stringify({ versionId: v.id }) });
    expect(promoted.status, await promoted.text()).toBe(200);
    return { t, slug: v.verticalSlug, version: v.id };
  })()).get(slug)!;
  const held = async (status: 'suspended' | 'archived', { jurisdiction, migrations }: { jurisdiction?: 'eu'; migrations?: [] } = {}) => {
    const { t, slug, version } = await served(migrations ? 'plain-acme' : 'notes-acme', migrations);
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, ...(jurisdiction ? { jurisdiction } : {}) });
    await host.admin.activateScope(staff, t, s);
    await host.admin.bindScopeVersion(staff, t, s, version);
    await host.admin.setScopeServingRef(staff, t, s, stableDeploymentRefFor(slug));
    await (status === 'suspended' ? host.admin.suspendScope(staff, t, s) : host.admin.archiveScope(staff, t, s));
    return { t, s };
  };
  type Held = Awaited<ReturnType<typeof held>>;
  const post = (w: Held, action: string, body?: unknown) =>
    app.request(`/tenants/${w.t}/scopes/${w.s}/${action}`, { method: 'POST', headers: auth, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) });
  const statusOf = async (w: Held) => (await host.admin.getScopeRecord(staff, w.t, w.s))?.status;
  const audited = async (w: Held, action: 'unsuspendScope' | 'unarchiveScope' | 'shredSubject' | 'subjectAccess') => (await host.admin.auditLog(staff, { tenantId: w.t, scopeId: w.s, action })).at(-1);
  const copies = (w: Held) => backups.list({ tenantId: w.t, scopeId: w.s as ScopeId });

  const RETURNS = [['suspended', 'unsuspend', 'unsuspendScope'], ['archived', 'unarchive', 'unarchiveScope']] as const;

  it.each(RETURNS)('%s and behind: copied while still held, and the answer and the audit row name the copy', async (status, action, audit) => {
    const w = await held(status);
    // A ledger, so it holds its data, but not of what the version declares.
    runs!.ledger = [{ ...LEDGER[0]!, version: '0000-old' }];
    let statusAtCopy: string | undefined;
    const dump = vi.spyOn(client, 'exportScope').mockImplementation(async () => ((statusAtCopy = await statusOf(w)), NOTES));
    const stamped = vi.spyOn(client, 'exportScopeStamped').mockImplementation(async () => ((statusAtCopy = await statusOf(w)), { tables: NOTES, loadStamp: null }) as never);
    const res = await post(w, action);
    dump.mockRestore();
    stamped.mockRestore();
    expect(res.status, await res.clone().text()).toBe(200);
    expect(statusAtCopy).toBe(status);
    const [backup, ...more] = await copies(w);
    expect(more).toEqual([]);
    const copy = { kind: 'backup', scopeId: w.s, capturedAt: backup!.capturedAt, expiresAt: backup!.expiresAt };
    expect(await res.json()).toMatchObject({ id: w.s, status: 'active', copy });
    expect(await audited(w, audit)).toMatchObject({ before: { status }, after: { status: 'active', copy } });
  });

  it.each(RETURNS)('%s with nothing owed: not copied, and the audit row says none was needed', async (status, action, audit) => {
    const w = await held(status);
    expect(await (await post(w, action)).json()).toMatchObject({ status: 'active', copy: 'not_needed' });
    expect([calls, await copies(w)]).toEqual([[], []]);
    expect((await audited(w, audit))?.after).toMatchObject({ copy: 'not_needed' });
  });

  it.each([
    ['suspended', 'unsuspend', 'unsuspendScope', 'the copy fails', () => { runs!.dump = new Error('locked at /srv/7'); }],
    ['archived', 'unarchive', 'unarchiveScope', 'the copy fails', () => { runs!.dump = new Error('locked at /srv/7'); }],
    ['suspended', 'unsuspend', 'unsuspendScope', 'the copy is empty', () => { runs!.dump = []; }],
    ['suspended', 'unsuspend', 'unsuspendScope', 'its ledger is not read and the app is gone', () => { runs = null; }],
  ] as const)('%s and %s where %4$s: 412, still held, until a person goes on without it', async (status, action, audit, _why, breaks) => {
    const w = await held(status);
    runs!.ledger = [{ ...LEDGER[0]!, version: '0000-old' }];
    breaks();
    const refused = await post(w, action);
    const text = await refused.text();
    expect([refused.status, heldScopeAsks(text), text.includes('/srv/7')]).toEqual([412, ['withoutCopy'], false]);
    expect(text).toContain(`The scope is still ${status}`);
    expect([await statusOf(w), await copies(w)]).toEqual([status, []]);
    // Only the acknowledgement goes on, and a garbled body is none.
    expect((await post(w, action, '{"acknowledge":')).status).toBe(400);
    expect((await post(w, action, { acknowledge: {} })).status).toBe(412);
    expect(await statusOf(w)).toBe(status);
    expect(await (await post(w, action, { acknowledge: { withoutCopy: true } })).json()).toMatchObject({ status: 'active', copy: 'without_copy' });
    expect((await audited(w, audit))?.after).toMatchObject({ copy: 'without_copy' });
  });

  const refusalOf = async (res: Response) => {
    const text = await res.text();
    return { status: res.status, reason: (JSON.parse(text) as { reason?: string }).reason, asks: heldScopeAsks(text), text };
  };
  const BOTH = { acknowledge: { unverified: true, withoutCopy: true } };

  // A deletion that wiped the data and then failed leaves the scope archived over nothing.
  it.each([
    ['its storage has no ledger', 'scope_empty', () => { runs!.ledger = []; }],
    ['its storage has a ledger and only the platform’s tables', 'scope_empty', () => { runs!.tables = ['_substrat_migrations', '_substrat_outbox']; }],
    ['the app does not hold it', 'scope_not_held', (s: ScopeId) => { runs!.ledger = new ControlPlaneError(409, scopeNotHeldRefusal(s)); }],
    // The app could not say, and the copy tried then holds nothing: that is the answer.
    ['the app does not answer and its copy is empty', 'scope_empty', () => { runs!.ledger = new ControlPlaneError(504, 'no answer'); runs!.dump = []; }],
  ] as const)('an archived scope stays archived where %s, whatever is acknowledged', async (_why, reason, breaks) => {
    const w = await held('archived');
    breaks(w.s);
    for (const body of [undefined, { acknowledge: { unverified: true } }, BOTH]) {
      expect(await refusalOf(await post(w, 'unarchive', body))).toMatchObject({
        status: 409, reason, asks: null, text: expect.stringContaining('There is nothing to bring back, and trying again does not change that'),
      });
    }
    expect([await statusOf(w), await copies(w)]).toEqual(['archived', []]);
  });

  const UNSAID = [
    ['refused', 'the app refused to say', () => { runs!.ledger = new ControlPlaneError(409, 'busy'); }],
    ['too-old', 'only a newer version of the app can say', () => { runs!.ledger = new ControlPlaneError(404, 'app refused', undefined, { body: '404 Not Found' }); }],
    ['no-answer', 'the app did not answer', () => { runs!.ledger = new ControlPlaneError(504, 'no answer'); }],
    ['no-deployment', 'no deployment is bound', () => { runs = null; }],
  ] as const;

  it.each(UNSAID.slice(0, 3))('nobody can say whether its data is there (%s): copied, and unarchived only with that acknowledged', async (answered, says, breaks) => {
    const w = await held('archived');
    breaks();
    const refused = await refusalOf(await post(w, 'unarchive'));
    expect(refused).toMatchObject({ status: 412, reason: `scope_${answered.replace('-', '_')}`, asks: ['unverified'] });
    expect(refused.text).toContain(says);
    expect(refused.text).toContain('A copy of what the app holds was taken');
    // Going on without a copy is not going on unchecked.
    expect((await refusalOf(await post(w, 'unarchive', { acknowledge: { withoutCopy: true } }))).asks).toEqual(['unverified']);
    expect(await statusOf(w)).toBe('archived');
    expect(await (await post(w, 'unarchive', { acknowledge: { unverified: true } })).json()).toMatchObject({ status: 'active', copy: { kind: 'backup' } });
    expect((await audited(w, 'unarchiveScope'))?.after).toMatchObject({ unverified: answered, copy: { kind: 'backup' } });
  });

  it.each(UNSAID)('nobody can say (%s) and no copy can be taken: one refusal asks for both, and only both go on', async (answered, says, breaks) => {
    const w = await held('archived');
    runs!.dump = new Error('locked at /srv/7');
    breaks();
    for (const body of [undefined, { acknowledge: { unverified: true } }]) {
      const refused = await refusalOf(await post(w, 'unarchive', body));
      expect(refused).toMatchObject({ status: 412, asks: ['unverified', 'withoutCopy'] });
      expect(refused.text).toMatch(/we could not check that the app's data is there .*, and no copy could be taken/);
      expect(refused.text).toContain(says);
      expect(refused.text).not.toContain('/srv/7');
    }
    expect([await statusOf(w), await copies(w)]).toEqual(['archived', []]);
    expect(await (await post(w, 'unarchive', BOTH)).json()).toMatchObject({ status: 'active', copy: 'without_copy' });
    expect((await audited(w, 'unarchiveScope'))?.after).toMatchObject({ unverified: answered, copy: 'without_copy' });
  });

  it('with both acknowledged a copy that can be taken is taken all the same', async () => {
    const w = await held('archived');
    runs!.ledger = new ControlPlaneError(504, 'no answer');
    expect(await (await post(w, 'unarchive', BOTH)).json()).toMatchObject({ status: 'active', copy: { kind: 'backup' } });
  });

  it('an app that has no migrations has no ledger to lose, and comes back', async () => {
    const w = await held('archived', { migrations: [] });
    runs = { ledger: [], tables: ['_substrat_meta'], dump: [] };
    expect(await (await post(w, 'unarchive')).json()).toMatchObject({ status: 'active', copy: 'not_needed' });
    expect((await audited(w, 'unarchiveScope'))?.after).not.toHaveProperty('unverified');
  });

  it('a scope whose stores were given up is refused by the host first, in its words, and nothing is asked', async () => {
    const w = await held('archived');
    await host.admin.markScopeStoresFenced(staff, w.t, w.s);
    runs!.ledger = [];
    const res = await post(w, 'unarchive', { acknowledge: { withoutCopy: true } });
    expect(res.status).toBe(409);
    expect(await res.text()).toContain('had its stores fenced by a reap');
    expect(await statusOf(w)).toBe('archived');
  });

  it.each([
    ['behind', 'copied first', () => { runs!.ledger = []; }, ['copy', 'erase'], { kind: 'backup' }],
    ['behind and its copy failing', 'erased all the same', () => { runs!.ledger = []; runs!.dump = new Error('locked'); }, ['copy', 'erase'], 'failed'],
    ['with nothing owed', 'not copied', () => {}, ['erase'], 'not_needed'],
  ] as const)('an erasure from a held scope %s: %s, on the admin row and not in the receipt', async (_state, _what, set, order, copy) => {
    const w = await held('suspended');
    set();
    const subjectId = dataSubjectId.parse(ulid());
    const res = await post(w, `subjects/${subjectId}/shred`);
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    expect(calls).toEqual(order);
    const receipt = (await res.json()) as object;
    expect(receipt).toMatchObject({ tombstoned: true });
    const row = await audited(w, 'shredSubject');
    expect(row?.before).toMatchObject({ copy: typeof copy === 'string' ? copy : expect.objectContaining(copy) });
    expect([receipt, row?.after]).toEqual([expect.not.objectContaining({ copy: expect.anything() }), expect.not.objectContaining({ copy: expect.anything() })]);
    expect(await statusOf(w)).toBe('suspended');
  });

  it.each([
    ['behind', 'copied first, then read', () => { runs!.ledger = []; }, ['copy', 'read'], 200, expect.objectContaining({ kind: 'backup' })],
    ['behind and its copy failing', 'refused with nothing read', () => { runs!.ledger = []; runs!.dump = new Error('locked'); }, ['copy'], 412, null],
    ['with nothing owed', 'read and not copied', () => {}, ['read'], 200, 'not_needed'],
    // No copy of it can be whole any more, so waiting for one would refuse the read for good.
    ['behind, in a region, a deletion begun on its stores', 'read without a copy', async (w: Held) => {
      runs!.ledger = [];
      await host.admin.markScopeStoresFenced(staff, w.t, w.s);
    }, ['read'], 200, 'stores_fenced'],
  ] as const)("a person's access read from a held scope %s: %s", async (state, _what, set, order, status, copy) => {
    const w = await held('archived', state.includes('in a region') ? { jurisdiction: 'eu' } : {});
    await set(w);
    const read = () => post(w, `subjects/${dataSubjectId.parse(ulid())}/access`, { reference: 'request 1', requesterVerified: true });
    const res = await read();
    expect(res.status, await res.clone().text()).toBe(status);
    expect(calls).toEqual(order);
    expect(await statusOf(w)).toBe('archived');
    if (status === 200) return void expect((await audited(w, 'subjectAccess'))?.before).toEqual({ copy });
    const said = await res.text();
    expect(said).toMatch(/nothing was read: .* Try again/);
    expect(said).not.toContain('withoutCopy');
    // Tried again once the copy can be taken, it is answered.
    runs!.dump = NOTES;
    expect((await read()).status).toBe(200);
  });

  it("an erasure from a held scope pinned to a region reaches the copy it has just made of it there", async () => {
    const w = await held('archived', { jurisdiction: 'eu' });
    runs!.ledger = [];
    const res = await post(w, `subjects/${dataSubjectId.parse(ulid())}/shred`);
    expect(res.status, await res.clone().text()).toBe(200);
    const { copy } = (await audited(w, 'shredSubject'))!.before as { copy: { kind: string; snapshotScopeId: ScopeId } };
    expect(copy).toMatchObject({ kind: 'snapshot', scopeId: w.s });
    // The person is in the copy, made before the erasure: it is erased from too, and the receipt names it.
    expect(calls).toEqual(['fork', 'erase', 'erase']);
    expect(erased).toEqual([w.s, copy.snapshotScopeId]);
    expect(await res.json()).toMatchObject({ forks: [{ scopeId: copy.snapshotScopeId, outcome: 'erased' }] });
    expect(await copies(w)).toEqual([]);
  });
});
