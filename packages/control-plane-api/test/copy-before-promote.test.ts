import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, substratError, tenantId, type PrincipalId, type PromoteSafetyCopy, type ScopeDumpTable, type ScopeId, type TenantId } from '@substrat-run/contracts';
import {
  ControlPlaneError,
  createR2BackupStore,
  deploymentRefFor,
  DEV_ACTOR_HEADER,
  firstBuilderAuth,
  mintPushToken,
  mintTenantToken,
  pushActorFor,
  pushTokenBuilderAuth,
  SERVICE_TOKEN_HEADER,
  stableDeploymentRefFor,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
  type BuilderIdentity,
  type VerticalClient,
} from '../src/index.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { heldManifest } from './held-manifest.js';

/**
 * K-79: a release that changes the database is served only after the data it migrates is copied, and
 * a copy that fails refuses it with nothing changed. `events` is the order things reached the
 * deployment: a copy's read of an install, and the serving upload that puts new code in front of it.
 */
describe('a promote copies what it migrates before the new code is served (K-79)', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const SECRET = 'copy-push-secret';
  const TENANT_SECRET = 'copy-tenant-secret';
  /** A builder sign-in as a reader hands it over, written into the request by the test. */
  const BUILDER_HEADER = 'x-test-builder';
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const { bucket, objects } = fakeBucket();
  let reads = 0;
  const backups = createR2BackupStore({ ...bucket, get: (key: string) => { reads += 1; return bucket.get(key); } });
  const scripts = new Map<string, Map<string, ScopeDumpTable[]>>();
  const at = (ref: string) => {
    if (!scripts.has(ref)) scripts.set(ref, new Map());
    return scripts.get(ref)!;
  };
  const events: string[] = [];
  /** What a read of an install throws, and the scripts that answer nobody. */
  const failing = new Map<string, Error>();
  const gone = new Set<string>();
  /** The installs whose script serves a copy marked as carried away. */
  const carriedAway = new Set<string>();
  /** Set to make the next serving upload fail, as an unreachable dispatch API does. */
  let uploadFails = false;

  const clientFor = (ref: string) => {
    const read = (sc: string) => {
      events.push(`copy ${sc}`);
      const why = failing.get(sc);
      if (why) throw why;
      return at(ref).get(sc) ?? [];
    };
    return {
      exportScope: async (sc: string) => read(sc),
      exportScopeStamped: async (sc: string) => ({ tables: read(sc), loadStamp: null }),
      snapshotScope: async ({ sourceScopeId, newScopeId }: { sourceScopeId: string; newScopeId: string }) => {
        const tables = read(sourceScopeId);
        at(ref).set(newScopeId, structuredClone(tables));
        return { tables: tables.length };
      },
      wipeCarriedCopy: async () => 'unfenced',
      loadMarker: async () => 'unfenced',
      keptCopy: async () => null,
      readTombstoneTable: async (sc: string) => ({ table: '_substrat_meta', columns: ['key', 'value'], rows: carriedAway.has(sc) ? [['carried_away', '{"to":"elsewhere"}']] : [] }),
      restoreScope: async (_t: string, sc: string, tables: ScopeDumpTable[]) => {
        at(ref).set(sc, tables);
        return { tables: tables.length };
      },
    } as unknown as VerticalClient;
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-copy-before-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, platformActorId.parse(ulid())),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(SECRET), (req) => {
        const raw = req.headers.get(BUILDER_HEADER);
        return raw ? (JSON.parse(raw) as BuilderIdentity) : null;
      }),
      deployVertical: async (ref) => {
        if (uploadFails) throw new Error('the dispatch API did not answer');
        events.push(`serve ${ref}`);
        at(ref);
      },
      fetchVerticalModules: async () => [{ name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' }],
      resolveVerticalRef: async (ref) => (gone.has(ref) ? undefined : clientFor(ref)),
      resolveVerticalVersion: async (slug, versionId) => clientFor(deploymentRefFor(slug, versionId)),
      scopeBackups: backups,
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    events.length = 0;
    failing.clear();
    gone.clear();
    carriedAway.clear();
    uploadFails = false;
  });

  const table = (note: string): ScopeDumpTable[] => [{ name: 'notes', ddl: 'CREATE TABLE notes(body TEXT)', columns: ['body'], rows: [[note]] }];

  /** A team with a private app served on prod at migration digest `g1`. */
  const world = async () => {
    const pin = `copy-${ulid().slice(-8).toLowerCase()}`;
    const t = tenantId.parse(ulid());
    const home = t;
    await host.admin.createTenant(staff, { id: t, slug: pin, name: pin });
    const push = async (version: string, migration: string) => {
      const manifest = {
        version,
        entry: 'worker.js',
        compatibilityDate: '2025-01-01',
        doClasses: ['ScopeDO'],
        bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
        digests: { manifest: `m-${version}`, permission: 'p', migration },
        registry: { permissions: [], roles: [], entityGrants: [] },
      };
      const fd = new FormData();
      fd.set('manifest', JSON.stringify(await heldManifest(manifest)));
      fd.set('tenant', pin);
      fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
      const res = await app.request(`/verticals/notes-${pin}/deploy`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
      expect(res.status).toBeLessThan(300);
      return (await res.json()) as { id: string; verticalSlug: string };
    };
    const v1 = await push('0.1.0', 'g1');
    const slug = v1.verticalSlug;
    const stable = stableDeploymentRefFor(slug);
    const promote = (versionId: string, acknowledge?: object, headers: Record<string, string> = auth) =>
      app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ versionId, ...(acknowledge ? { acknowledge } : {}) }),
      });
    /** The migration acknowledgement a person gives, with the review it answers. */
    const acked = async (versionId: string) => {
      const base = (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId;
      const res = await app.request(`/verticals/${encodeURIComponent(slug)}/versions/${versionId}/migrations?base=${base}`, { headers: auth });
      return { migrationChange: true, review: ((await res.json()) as { review: object }).review };
    };
    expect((await promote(v1.id)).status).toBe(200);
    const install = async (opts: { jurisdiction?: 'eu'; note?: string; team?: TenantId } = {}): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      const t = opts.team ?? home;
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, ...(opts.jurisdiction ? { jurisdiction: opts.jurisdiction } : {}) });
      await host.admin.activateScope(staff, t, s);
      await host.admin.bindScopeVersion(staff, t, s, v1.id);
      at(stable).set(s, table(opts.note ?? 'before'));
      return s;
    };
    /** Another team, with an install of this app on the script it serves from. */
    const elsewhere = async () => {
      const team = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: team, slug: `other-${team.toLowerCase()}`, name: 'other' });
      return { team, s: await install({ team, note: 'theirs' }) };
    };
    const prod = async () => (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')!;
    return { t, slug, stable, v1, push, promote, acked, install, elsewhere, prod };
  };
  type World = Awaited<ReturnType<typeof world>>;
  const backupsOf = (t: TenantId, s: ScopeId) => backups.list({ tenantId: t, scopeId: s });
  const recordOf = async (w: World, versionId: string) =>
    (await host.admin.auditLog(staff, {})).filter((e) => e.action === 'promoteVersion' && JSON.stringify(e.after).includes(versionId));

  it('copies every install to the backup store, then serves; the copy is the data as it was and ends in 30 days', async () => {
    const w = await world();
    const [a, b] = [await w.install({ note: 'a before' }), await w.install({ note: 'b before' })];
    const v2 = await w.push('0.2.0', 'g2');
    events.length = 0;
    const before = Date.now();
    const res = await w.promote(v2.id, await w.acked(v2.id));
    expect(res.status).toBe(200);
    const { safetyCopies } = (await res.json()) as { safetyCopies: PromoteSafetyCopy[] };
    // #4698: a promote's copy is not a retirement's, so nothing is read back: it gains no read of the bucket.
    expect(reads).toBe(0);

    expect([...events.slice(0, 2)].sort()).toEqual([`copy ${a}`, `copy ${b}`].sort());
    expect(events.slice(2)).toEqual([`serve ${w.stable}`]);
    for (const [s, note] of [[a, 'a before'], [b, 'b before']] as const) {
      const [backup, ...more] = await backupsOf(w.t, s);
      expect(more).toEqual([]);
      const kept = Date.parse(backup!.expiresAt!) - before;
      expect(kept).toBeGreaterThanOrEqual(30 * 86_400_000);
      expect(kept).toBeLessThan(30 * 86_400_000 + 60_000);
      expect(safetyCopies).toContainEqual({ kind: 'backup', scopeId: s, capturedAt: backup!.capturedAt, expiresAt: backup!.expiresAt, leftOut: 'not known' });
      expect((await (await backups.get(backup!))!.entry(0)).tables[0]!.rows).toEqual([[note]]);
      expect(await host.admin.getScopeRecord(staff, w.t, s)).toMatchObject({ servingRef: w.stable, verticalVersionId: v2.id });
    }
    // No fork beside them: the install's own deployment holds nothing more than it did.
    expect((await host.admin.listScopes(staff, { tenantId: w.t })).filter((s) => s.forkedFrom)).toEqual([]);

    // The twin: a release that leaves the database as it is copies nothing and asks nothing.
    const v3 = await w.push('0.3.0', 'g2');
    events.length = 0;
    const codeOnly = await w.promote(v3.id);
    expect(codeOnly.status).toBe(200);
    expect(await codeOnly.json()).not.toHaveProperty('safetyCopies');
    expect(events).toEqual([`serve ${w.stable}`]);
  });

  it('the answer and the audit row name each copy, and what a restore of it does not put back', async () => {
    const w = await world();
    const s = await w.install();
    const objects = [
      { type: 'index' as const, name: 'notes_body', ddl: 'CREATE INDEX notes_body ON notes (body)' },
      { type: 'trigger' as const, name: 'notes_keep', ddl: "CREATE TRIGGER notes_keep BEFORE DELETE ON notes BEGIN SELECT RAISE(ABORT, 'kept'); END" },
      { type: 'trigger' as const, name: 'notes_upper', ddl: 'CREATE TRIGGER notes_upper AFTER INSERT ON notes BEGIN UPDATE notes SET body = upper(body); END' },
    ];
    at(w.stable).set(s, [{ ...table('kept')[0]!, objects, objectKinds: ['index', 'trigger', 'view'] }]);
    const v2 = await w.push('0.2.0', 'g2');
    const res = await w.promote(v2.id, await w.acked(v2.id));
    expect(res.status).toBe(200);
    const { safetyCopies } = (await res.json()) as { safetyCopies: PromoteSafetyCopy[] };
    expect(safetyCopies).toMatchObject([{ kind: 'backup', scopeId: s, leftOut: ['notes_upper'] }]);
    const [record] = await recordOf(w, v2.id);
    expect(record!.after).toMatchObject({ safetyCopies });

    // One a restore would refuse whole is no safety copy.
    at(w.stable).set(s, [{ ...table('kept')[0]!, objects: [{ ...objects[0]!, ddl: `${objects[0]!.ddl}; DROP TABLE notes` }] }]);
    const v3 = await w.push('0.3.0', 'g3');
    const refused = await w.promote(v3.id, await w.acked(v3.id));
    expect(refused.status).toBe(412);
    expect(((await refused.json()) as { detail: string }).detail).toContain('a restore would refuse it');
    // Nor kept, where it would be listed as a good one.
    expect((await backupsOf(w.t, s)).map((b) => b.capturedAt)).toEqual([(safetyCopies[0] as { capturedAt: string }).capturedAt]);
    expect(await w.prod()).toMatchObject({ versionId: v2.id });

    // A build that says nothing of views, and does not let the platform read them: the answer says so.
    at(w.stable).set(s, [{ ...table('kept')[0]!, objects }]);
    const unsaid = await w.promote(v3.id, await w.acked(v3.id));
    expect(unsaid.status).toBe(200);
    expect(await unsaid.json()).toMatchObject({ safetyCopies: [{ leftOut: ['notes_upper', 'any views the app has'] }] });
  });

  it('a copy that fails refuses the release with nothing changed; `withoutCopy` goes on, and is recorded', async () => {
    const w = await world();
    const [a, b] = [await w.install(), await w.install()];
    const v2 = await w.push('0.2.0', 'g2');
    const ack = await w.acked(v2.id);
    const order = (await host.admin.listScopes(staff, { tenantId: w.t, vertical: w.slug, status: ['active'] })).map((s) => s.id);
    const [first, second] = order as [ScopeId, ScopeId];
    expect([a, b]).toContain(second);
    failing.set(second, new Error('database is locked at /srv/7'));
    events.length = 0;
    const refused = await w.promote(v2.id, ack);
    expect(refused.status).toBe(412);
    const said = (await refused.json()) as { detail: string; reason: string; scopeId: string; reference: string };
    expect(said).toMatchObject({ reason: 'pre_promote_copy_failed', scopeId: second });
    expect(said.detail).toMatch(/^nothing was changed: the safety copy of install \S+ could not be taken/);
    expect(said.detail).toContain('release it without a copy');
    // Nothing moved: not the channel, not the code, not an install, and no acknowledgement is on record.
    expect(events.filter((e) => e.startsWith('serve'))).toEqual([]);
    expect(await w.prod()).toMatchObject({ versionId: w.v1.id, servingVersionId: w.v1.id });
    for (const s of [first, second]) expect((await host.admin.getScopeRecord(staff, w.t, s))?.verticalVersionId).toBe(w.v1.id);
    expect(await recordOf(w, v2.id)).toEqual([]);
    // The copy already taken of the other keeps its ordinary end.
    expect((await backupsOf(w.t, first)).map((c) => typeof c.expiresAt)).toEqual(['string']);
    expect(await backupsOf(w.t, second)).toEqual([]);
    const row = await vi.waitFor(async () => {
      const found = (await host.admin.listOpsFailures(staff, { operation: 'promote.serve', vertical: w.slug })).find((r) => r.tenantId === null && r.reference === said.reference);
      expect(found).toBeDefined();
      return found!;
    });
    expect(row).toMatchObject({ stage: 'pre-promote-copy', message: 'database is locked at /srv/7' });

    events.length = 0;
    const res = await w.promote(v2.id, { ...ack, withoutCopy: true });
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty('safetyCopies');
    expect(events).toEqual([`serve ${w.stable}`]);
    const [record] = await recordOf(w, v2.id);
    expect(record).toMatchObject({ actor: staff, after: { acknowledged: { ...ack, withoutCopy: true } } });
  });

  it('an install holding bytes is copied like any other, and its copy restores them', async () => {
    const w = await world();
    const s = await w.install();
    // With its objects, as a current build exports it, so the restore has nothing to refuse it for.
    const files = { name: 'files', ddl: 'CREATE TABLE files(body)', columns: ['body'], objects: [], objectKinds: ['index', 'trigger', 'view'], rows: [[new Uint8Array([0, 255, 7])], [new Uint8Array(0)], [Infinity], [null]] };
    at(w.stable).set(s, [files]);
    const v2 = await w.push('0.2.0', 'g2');
    expect((await w.promote(v2.id, await w.acked(v2.id))).status).toBe(200);
    const [copy] = await backupsOf(w.t, s);
    at(w.stable).set(s, []);
    const restored = await app.request(`/tenants/${w.t}/scopes/${s}/backups/${copy!.capturedAt}/restore`, { method: 'POST', headers: auth });
    expect(restored.status, await restored.clone().text()).toBe(200);
    expect(at(w.stable).get(s)).toEqual([files]);
  });

  it('a version that would be refused is refused first, and copies nothing', async () => {
    const w = await world();
    await w.install();
    const v2 = await w.push('0.2.0', 'g2');
    events.length = 0;
    const unacknowledged = await w.promote(v2.id);
    expect(unacknowledged.status).toBe(409);
    expect(await unacknowledged.text()).toContain('acknowledge it explicitly');
    expect(events).toEqual([]);
    // `withoutCopy` is no acknowledgement of the change itself.
    expect((await w.promote(v2.id, { withoutCopy: true })).status).toBe(412);
    expect((await w.promote(v2.id, { withoutCopy: true, review: (await w.acked(v2.id)).review })).status).toBe(409);
    // A break of what other apps import is answered by the route, not thrown past it: the same holds.
    const ack = await w.acked(v2.id);
    const gate = vi.spyOn(host.admin, 'promoteVersion').mockRejectedValue(substratError('precondition_failed', 'promotion drops or re-versions 1 exported event type(s)'));
    try {
      expect((await w.promote(v2.id, ack)).status).toBe(409);
    } finally {
      gate.mockRestore();
    }
    expect(events).toEqual([]);
    expect((await w.prod()).versionId).toBe(w.v1.id);
  });

  it('compares with the code that runs, not with the version a record names', async () => {
    const w = await world();
    const s = await w.install();
    const v2 = await w.push('0.2.0', 'g2');
    expect((await w.promote(v2.id, await w.acked(v2.id))).status).toBe(200);
    // The record stayed behind: it names a version of another digest than the one that runs.
    await host.admin.bindScopeVersion(staff, w.t, s, w.v1.id);
    const v3 = await w.push('0.3.0', 'g2');
    events.length = 0;
    expect((await w.promote(v3.id)).status).toBe(200);
    expect(events).toEqual([`serve ${w.stable}`]);

    // And the other way: prod already names v4, whose serve failed, so no digest moves and the data
    // would still be migrated by a retry.
    const v4 = await w.push('0.4.0', 'g3');
    uploadFails = true;
    expect((await w.promote(v4.id, await w.acked(v4.id))).status).toBe(502);
    uploadFails = false;
    expect(await w.prod()).toMatchObject({ versionId: v4.id, servingVersionId: v3.id });
    events.length = 0;
    expect((await w.promote(v4.id)).status).toBe(200);
    expect(events).toEqual([`copy ${s}`, `serve ${w.stable}`]);
  });

  it('an install pinned to a jurisdiction keeps the copy in its own deployment, taken before the serve', async () => {
    const w = await world();
    const s = await w.install({ jurisdiction: 'eu', note: 'stays in the EU' });
    const v2 = await w.push('0.2.0', 'g2');
    events.length = 0;
    const held = objects.size;
    const res = await w.promote(v2.id, await w.acked(v2.id));
    expect(res.status).toBe(200);
    const { safetyCopies: [copy] } = (await res.json()) as { safetyCopies: PromoteSafetyCopy[] };
    expect(copy).toMatchObject({ kind: 'snapshot', scopeId: s });
    if (copy?.kind !== 'snapshot') throw new Error('unreachable');
    expect(events).toEqual([`copy ${s}`, `serve ${w.stable}`]);
    expect(objects.size).toBe(held); // not a byte of it in the platform's bucket
    const fork = await host.admin.getScopeRecord(staff, w.t, scopeId.parse(copy.snapshotScopeId));
    expect(fork).toMatchObject({ forkedFrom: s, kind: 'archive', servingRef: w.stable, verticalVersionId: w.v1.id, expiresAt: copy.expiresAt });
    expect(at(w.stable).get(copy.snapshotScopeId)).toEqual(table('stays in the EU'));
  });

  describe("another team's install of a private app", () => {
    const silent = (w: { team: TenantId; s: ScopeId }, said: string) => {
      expect(said).not.toContain(w.s);
      expect(said).not.toContain(w.team);
    };

    it("is copied after the owner's, before the serve, and is said in numbers", async () => {
      const w = await world();
      const mine = await w.install();
      const theirs = await w.elsewhere();
      const v2 = await w.push('0.2.0', 'g2');
      const ack = await w.acked(v2.id);
      events.length = 0;
      const res = await w.promote(v2.id, ack);
      const said = await res.text();
      expect(res.status, said).toBe(200);
      expect(events).toEqual([`copy ${mine}`, `copy ${theirs.s}`, `serve ${w.stable}`]);
      expect(await backupsOf(theirs.team, theirs.s)).toHaveLength(1);
      expect(JSON.parse(said)).toMatchObject({ safetyCopies: [{ scopeId: mine }], otherTeamsCopied: { installs: 1, teams: 1 } });
      silent(theirs, said);
    });

    it('whose copy fails refuses the release with nothing moved, and names no install', async () => {
      const w = await world();
      const theirs = await w.elsewhere();
      failing.set(theirs.s, new ControlPlaneError(409, `scope ${theirs.s} is busy`));
      const v2 = await w.push('0.2.0', 'g2');
      const ack = await w.acked(v2.id);
      events.length = 0;
      const res = await w.promote(v2.id, ack);
      const said = await res.text();
      expect(res.status, said).toBe(412);
      expect(said).toContain('the safety copy of an install in another team could not be taken (reference ');
      expect(JSON.parse(said)).toMatchObject({ reason: 'pre_promote_copy_failed' });
      silent(theirs, said);
      expect(events.filter((e) => e.startsWith('serve'))).toEqual([]);
    });

    it('whose script serves an emptied copy is acknowledged in counts, never by name', async () => {
      const w = await world();
      const theirs = await w.elsewhere();
      carriedAway.add(theirs.s);
      const v2 = await w.push('0.2.0', 'g2');
      const ack = await w.acked(v2.id);
      const refused = await w.promote(v2.id, ack);
      const said = await refused.text();
      expect(refused.status, said).toBe(412);
      expect(JSON.parse(said)).toMatchObject({ reason: 'pre_promote_no_copy', noCopy: { installs: 1, teams: 1 } });
      silent(theirs, said);
    });
  });

  it('names how many suspended and archived installs it did not copy, other teams’ without their status, and only where the database changes', async () => {
    const w = await world();
    const mine = await w.install();
    const [paused, away] = [await w.install(), await w.install()];
    const theirs = await w.elsewhere();
    await host.admin.suspendScope(staff, w.t, paused);
    await host.admin.archiveScope(staff, w.t, away);
    await host.admin.archiveScope(staff, theirs.team, theirs.s);
    const codeOnly = await w.promote((await w.push('0.1.1', 'g1')).id);
    expect(codeOnly.status).toBe(200);
    expect(await codeOnly.json()).not.toHaveProperty('heldInstalls');

    const v2 = await w.push('0.2.0', 'g2');
    const ack = await w.acked(v2.id);
    events.length = 0;
    const res = await w.promote(v2.id, ack);
    const said = await res.text();
    expect(res.status, said).toBe(200);
    expect(JSON.parse(said).heldInstalls).toEqual({ suspended: 1, archived: 1, otherTeams: 1 });
    expect(events).toEqual([`copy ${mine}`, `serve ${w.stable}`]);
    for (const s of [paused, away, theirs.s]) expect(said).not.toContain(s);
  });

  it('a listed app is released as before, with no copy (K-65)', async () => {
    const w = await world();
    const s = await w.install();
    await host.admin.admitVersion(staff, w.v1.id);
    await host.admin.setVerticalListed(staff, w.slug, true);
    const next = await w.push('1.0.0', 'g2');
    await host.admin.admitVersion(staff, next.id);
    events.length = 0;
    const res = await w.promote(next.id, await w.acked(next.id));
    expect([res.status, await res.text()]).toEqual([200, expect.not.stringContaining('safetyCopies')]);
    expect(events.filter((e) => e.startsWith('copy'))).toEqual([]);
    expect(await backupsOf(w.t, s)).toEqual([]);
  });

  it('never calls a copy what is not the install’s data: its script out of reach, or a copy of nothing', async () => {
    const w = await world();
    const s = await w.install();
    const v2 = await w.push('0.2.0', 'g2');
    const ack = await w.acked(v2.id);
    const detail = async () => {
      const res = await w.promote(v2.id, ack);
      expect(res.status).toBe(412);
      return ((await res.json()) as { detail: string }).detail;
    };
    // The bound version's script answers, and holds nothing: falling back to it would be a false copy.
    gone.add(w.stable);
    expect(await detail()).toContain('(the deployment it runs on could not be reached)');
    gone.clear();
    at(w.stable).delete(s);
    expect(await detail()).toContain('(the copy holds none of the app’s data)');
    expect(await backupsOf(w.t, s)).toEqual([]);
    expect((await w.prod()).versionId).toBe(w.v1.id);
  });

  it('a builder is told why a busy install could not be copied, and what to do', async () => {
    const w = await world();
    const s = await w.install();
    const v2 = await w.push('0.2.0', 'g2');
    const ack = await w.acked(v2.id);
    const token = await mintPushToken(SECRET, { actor: await pushActorFor(w.t), tenantId: w.t, tenantSlug: w.slug.split('/')[0]! });
    // The platform's own refusal, as `transferScope` throws it: no answered body.
    failing.set(s, new ControlPlaneError(409, 'one of its tables has a unique index on an expression. Rebuild the app'));
    const refused = await w.promote(v2.id, ack, { [SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' });
    expect(refused.status).toBe(412);
    expect(((await refused.json()) as { detail: string }).detail).toContain('unique index on an expression. Rebuild the app');
  });

  it('a builder is told a copy failed and which install, never what a deployment threw', async () => {
    const w = await world();
    const s = await w.install();
    const v2 = await w.push('0.2.0', 'g2');
    const ack = await w.acked(v2.id);
    const token = await mintPushToken(SECRET, { actor: await pushActorFor(w.t), tenantId: w.t, tenantSlug: w.slug.split('/')[0]! });
    const asBuilder = { [SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' };
    // Thrown, or answered by the deployment as a refusal of its own.
    const answered = 'no table at /srv/7';
    for (const cause of [new Error('database is locked at /srv/7'), new ControlPlaneError(409, answered, undefined, { body: answered })]) {
      failing.set(s, cause);
      const refused = await w.promote(v2.id, ack, asBuilder);
      expect(refused.status).toBe(412);
      const body = await refused.text();
      expect(body).toContain(s);
      expect(body).toContain('reference ');
      expect(body).not.toContain('/srv/7');
    }
    // The same person who acknowledges the database change may go on without the copy.
    expect((await w.promote(v2.id, { ...ack, withoutCopy: true }, asBuilder)).status).toBe(200);
  });

  // K-79 (amended): a skipped copy is acknowledged by a person; a push token signs in no one.
  it('a push token may not acknowledge a skipped copy', async () => {
    const w = await world();
    const s = await w.install();
    const v2 = await w.push('0.2.0', 'g2');
    const token = await mintPushToken(SECRET, { actor: await pushActorFor(w.t), tenantId: w.t, tenantSlug: w.slug.split('/')[0]! });
    const refused = await w.promote(v2.id, { ...(await w.acked(v2.id)), copySkipped: [s] }, { [SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' });
    expect(refused.status, await refused.clone().text()).toBe(403);
    expect(((await refused.json()) as { detail: string }).detail).toContain('acknowledged by a person');
  });

  // The dashboard's credential is a tenant token that names the person signed in to it (`onBehalfOf`).
  it('a tenant credential acknowledges a missing copy only when it names a person', async () => {
    const w = await world();
    const s = await w.install();
    const theirs = await w.elsewhere();
    carriedAway.add(theirs.s); // no copy of another team's install, so it is acknowledged in counts
    const v2 = await w.push('0.2.0', 'g2');
    const ack = await w.acked(v2.id);
    const counted = { ...ack, noCopy: { installs: 1, teams: 1 } };
    const signedAs = async (claims: { principal?: PrincipalId }) => ({
      [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: w.t, ...claims }),
      'content-type': 'application/json',
    });
    for (const acknowledge of [{ ...ack, copySkipped: [s] }, counted]) {
      const refused = await w.promote(v2.id, acknowledge, await signedAs({}));
      expect(refused.status, await refused.clone().text()).toBe(403);
      expect(((await refused.json()) as { detail: string }).detail).toContain('acknowledged by a person');
    }
    expect((await w.prod()).versionId).toBe(w.v1.id);
    const res = await w.promote(v2.id, counted, await signedAs({ principal: principalId.parse(ulid()) }));
    expect(res.status, await res.clone().text()).toBe(200);
  });

  // The route gate answers a scope or build credential before this handler is reached; either way it
  // acknowledges nothing. The same sign-in with a person and no bound is let through.
  it('a builder sign-in bound to a scope or a build may not acknowledge a skipped copy', async () => {
    const w = await world();
    const s = await w.install();
    const v2 = await w.push('0.2.0', 'g2');
    const ack = { ...(await w.acked(v2.id)), copySkipped: [s] };
    const signIn = async (bound: object) => ({
      [BUILDER_HEADER]: JSON.stringify({ actor: await pushActorFor(w.t), tenantId: w.t, tenantSlug: w.slug.split('/')[0]!, person: { id: 'person-1' }, ...bound }),
      'content-type': 'application/json',
    });
    const scope = { scope: { scopeId: s, issuer: 'https://issuer.example', sub: 'sub-1', verifiedEmail: null } };
    const build = { build: { vertical: w.slug, revision: 'a'.repeat(40), version: '0.2.0', buildId: ulid() } };
    for (const bound of [scope, build]) {
      const refused = await w.promote(v2.id, ack, await signIn(bound));
      expect(refused.status, await refused.clone().text()).toBe(403);
      expect((await w.prod()).versionId).toBe(w.v1.id);
    }
    const res = await w.promote(v2.id, ack, await signIn({}));
    expect(res.status, await res.clone().text()).toBe(200);
  });
});
