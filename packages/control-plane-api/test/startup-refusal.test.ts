import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeDumpTable } from '@substrat-run/contracts';
import {
  createR2BackupStore,
  deploymentRefFor,
  DeployUploadError,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  stableDeploymentRefFor,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
  type VerticalBundle,
  type VerticalClient,
} from '../src/index.js';
import { saysStartupTooSlow, STARTUP_RETRY_WAITS_MS } from '../src/startup-refusal.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { fakeBucket } from './fake-r2-bucket.js';
import { heldManifest } from './held-manifest.js';

/** What Cloudflare answers for a script over the startup limit, and for one that throws at import. */
const answer = (message: string) => JSON.stringify({ result: null, success: false, errors: [{ code: 10021, message }], messages: [] });
const SLOW = answer('Error: Script startup exceeded CPU time limit.\n');
const THROWS = answer('Uncaught Error: Script startup exceeded CPU time limit, says the app');

it('reads a slow start off the error and its message, never off a script that throws', () => {
  expect(saysStartupTooSlow(SLOW)).toBe(true);
  for (const other of [THROWS, answer('Uncaught Error'), SLOW.replace('10021', '10013'), 'upstream unavailable', 'null', '{"errors":[null]}']) {
    expect(saysStartupTooSlow(other), other).toBe(false);
  }
});

it('waits 2 s and then 5 s: two tries after the first', () => {
  expect(STARTUP_RETRY_WAITS_MS).toEqual([2_000, 5_000]);
});

describe('a promote whose upload is refused for a slow start', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const SECRET = 'startup-tenant-secret';
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  /** Everything a promote did outside the directory, in order. */
  const events: string[] = [];
  const uploads: unknown[] = [];
  /** What the next uploads are refused with, first to last; an upload past the end is accepted. */
  let refusals: Error[] = [];
  /** Run as an upload is refused: what happens elsewhere during the wait. */
  let meanwhile: (() => Promise<unknown>) | null = null;

  const slow = (ref: string) => new DeployUploadError(400, `WfP upload failed (400) for '${ref}': ${SLOW}`, true);
  const tables: ScopeDumpTable[] = [{ name: 'notes', ddl: 'CREATE TABLE notes(body TEXT)', columns: ['body'], rows: [['kept']] }];
  /** A deployment that writes down every call it gets. */
  const answers: Record<string, unknown> = {
    exportScope: tables,
    exportScopeStamped: { tables, loadStamp: null },
    loadMarker: 'unfenced',
    wipeCarriedCopy: 'unfenced',
    keptCopy: null,
    readTombstoneTable: { table: '_substrat_meta', columns: ['key', 'value'], rows: [] },
    reconcileInstance: {},
  };
  const client = Object.fromEntries(
    Object.entries(answers).map(([name, value]) => [name, async () => {
      events.push(`app ${name}`);
      return value;
    }]),
  ) as unknown as VerticalClient;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-startup-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, platformActorId.parse('01JZ00000000000000000000SV')),
      tenantTokenSecret: SECRET,
      deployVertical: async (ref, bundle, inPlace) => {
        events.push('upload');
        uploads.push({ ref, bundle, inPlace });
        const refused = refusals.shift();
        if (!refused) return;
        const during = meanwhile;
        meanwhile = null;
        await during?.();
        throw refused;
      },
      startupRetryWaitsMs: [1, 1],
      fetchVerticalModules: async () => [{ name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' }],
      resolveVerticalRef: async () => client,
      resolveVerticalVersion: async () => client,
      scopeBackups: createR2BackupStore(fakeBucket().bucket),
      startReconcileWarmup: async () => void events.push('warm-up'),
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    refusals = [];
    meanwhile = null;
  });

  /** A team with one install served at 0.1.0, and 0.2.0 pushed, which changes the database. */
  const world = async () => {
    const pin = `slow-${ulid().toLowerCase()}`;
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: pin, name: pin });
    const deploy = async (version: string, migration: string) => {
      const fd = new FormData();
      fd.set('manifest', JSON.stringify(await heldManifest({
        version,
        entry: 'worker.js',
        compatibilityDate: '2025-01-01',
        doClasses: ['ScopeDO'],
        bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
        digests: { manifest: `m-${version}`, permission: 'p', migration },
        registry: { permissions: [], roles: [], entityGrants: [] },
      })));
      fd.set('tenant', pin);
      fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
      return app.request('/verticals/notes/deploy', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
    };
    const push = async (version: string, migration: string) => {
      const res = await deploy(version, migration);
      expect(res.status, await res.clone().text()).toBeLessThan(300);
      return (await res.json()) as { id: string; verticalSlug: string };
    };
    const v1 = await push('0.1.0', 'g1');
    const slug = v1.verticalSlug;
    const path = `/verticals/${encodeURIComponent(slug)}`;
    const promote = async (versionId: string, headers: Record<string, string> = auth) => {
      const base = (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId;
      const read = base ? await app.request(`${path}/versions/${versionId}/migrations?base=${base}`, { headers: auth }) : null;
      const review = read ? ((await read.json()) as { review?: object }).review : undefined;
      return app.request(`${path}/channels/prod/promote`, {
        method: 'POST', headers, body: JSON.stringify({ versionId, ...(review ? { acknowledge: { migrationChange: true, review } } : {}) }),
      });
    };
    expect((await promote(v1.id)).status).toBe(200);
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    await host.admin.activateScope(staff, t, s);
    await host.admin.bindScopeVersion(staff, t, s, v1.id);
    const v2 = await push('0.2.0', 'g2');
    const served = async () => (await host.admin.verticalServing(staff, slug))?.versionId;
    const rows = async () => {
      const res = await app.request(`/ops-failures?operation=promote.serve&vertical=${encodeURIComponent(slug)}`, { headers: auth });
      return ((await res.json()) as { entries: { stage: string; tenantId: string | null; message: string }[] }).entries;
    };
    /** Promote 0.2.0, and what it did: the steps outside the directory, the uploads, the admin log. */
    const trail = async () => {
      events.length = 0;
      uploads.length = 0;
      const logged = new Set((await host.admin.auditLog(staff, {})).map((e) => e.id));
      const res = await promote(v2.id);
      const log = (await host.admin.auditLog(staff, {})).filter((e) => !logged.has(e.id)).map((e) => e.action);
      return { res, events: [...events], uploads: [...uploads], log: log.sort() };
    };
    return { t, s, slug, stable: stableDeploymentRefFor(slug), v1, v2, push, deploy, promote, served, rows, trail };
  };

  it('tries the upload again, and nothing else runs twice', async () => {
    const plain = await (await world()).trail();
    expect(plain.res.status).toBe(200);
    // The control does what a promote that migrates does: the copy, one upload, the rebind, the warm-up.
    expect(plain.events.filter((e) => e === 'upload')).toHaveLength(1);
    expect(plain.events.some((e) => e.startsWith('app exportScope'))).toBe(true);
    expect(plain.events).toContain('warm-up');
    expect(plain.log).toEqual(expect.arrayContaining(['promoteVersion', 'setVerticalServing', 'bindScopeVersion']));

    const w = await world();
    refusals = [slow(w.stable), slow(w.stable)];
    const retried = await w.trail();
    expect(retried.res.status, await retried.res.clone().text()).toBe(200);
    expect(retried.uploads).toHaveLength(3);
    // The same upload each time, from the same migration base.
    expect(retried.uploads[1]).toEqual(retried.uploads[0]);
    expect(retried.uploads[2]).toEqual(retried.uploads[0]);
    const withoutRetries = retried.events.filter((e, i) => e !== 'upload' || retried.events[i - 1] !== 'upload');
    expect(withoutRetries).toEqual(plain.events);
    expect(retried.log).toEqual(plain.log);
    expect(await w.served()).toBe(w.v2.id);
    expect(await host.admin.getScopeRecord(staff, w.t, w.s)).toMatchObject({ verticalVersionId: w.v2.id });

    // Both refusals stay on the record, for staff, though the promote succeeded.
    const rows = await w.rows();
    expect(rows.map((r) => [r.stage, r.tenantId])).toEqual([['startup-retry', null], ['startup-retry', null]]);
    expect(rows.map((r) => r.message.slice(0, 18)).sort()).toEqual(['try 1 of 3 refused', 'try 2 of 3 refused']);
    for (const r of rows) expect(r.message).toContain('exceeded CPU time limit');
  });

  it('gives up after two more tries, and tells the owner why and what to do, with nothing of the platform’s', async () => {
    const w = await world();
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers: auth, body: JSON.stringify({ tenantId: w.t }) });
    const asTeam = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    // As the team, and as staff, which is how the dashboard asks for a team.
    for (const headers of [asTeam, auth]) {
      uploads.length = 0;
      refusals = [slow(w.stable), slow(w.stable), slow(w.stable)];
      const res = await w.promote(w.v2.id, headers);
      expect(res.status).toBe(502);
      expect(uploads).toHaveLength(3);
      const text = await res.text();
      const { detail, reference } = JSON.parse(text) as { detail: string; reference: string };
      expect(detail).toContain('takes too long to start');
      expect(detail).toContain('error 10021');
      expect(detail).toContain('on first use');
      expect(detail).toContain(`Promote again to retry (reference ${reference})`);
      for (const inner of [w.stable, 'WfP', 'success']) expect(text).not.toContain(inner);
    }
    expect(await w.served()).toBe(w.v1.id);
    const rows = await w.rows();
    const teams = rows.filter((r) => r.tenantId === w.t);
    expect(teams.length).toBeGreaterThan(0);
    for (const r of teams) expect(r.message).not.toContain(w.stable);
    expect(rows.some((r) => r.tenantId === null && r.stage === 'serve-in-place' && r.message.includes(w.stable))).toBe(true);
  });

  it.each([
    ['a script that throws at import', (ref: string) => new DeployUploadError(400, `WfP upload failed (400) for '${ref}': ${THROWS}`)],
    ['a runtime that is down', (ref: string) => new DeployUploadError(503, `WfP upload failed (503) for '${ref}': unavailable`)],
    ['a failure with no answer', () => new Error('Script startup exceeded CPU time limit')],
  ])('does not try again for %s', async (_what, refusal) => {
    const w = await world();
    refusals = [refusal(w.stable)];
    const { res, uploads: sent } = await w.trail();
    expect(res.status).toBe(502);
    expect(sent).toHaveLength(1);
    expect((await w.rows()).some((r) => r.stage === 'startup-retry')).toBe(false);
  });

  it('sends the stores of a tenant who installed the app during the wait', async () => {
    const w = await world();
    const joined = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: joined, slug: `joined-${joined.toLowerCase()}`, name: 'Joined' });
    refusals = [slow(w.stable)];
    meanwhile = async () => {
      await host.provisionTenantStore(staff, { tenantId: joined, vertical: w.slug, binding: 'DB' });
      await host.provisionBlobStore(staff, { tenantId: joined, vertical: w.slug, binding: 'FILES' });
    };
    const { res, uploads: sent } = await w.trail();
    expect(res.status, await res.clone().text()).toBe(200);
    const added = (type: string) => sent.map((u) => (u as { bundle: VerticalBundle }).bundle.bindings.filter((b) => b.type === type).length);
    expect(added('d1')).toEqual([0, 1]);
    expect(added('r2_bucket')).toEqual([0, 1]);
  });

  it('stops when another version was promoted during the wait, and leaves that one serving', async () => {
    const w = await world();
    const v3 = await w.push('0.3.0', 'g2');
    refusals = [slow(w.stable)];
    meanwhile = async () => expect((await w.promote(v3.id)).status).toBe(200);
    const { res, uploads: sent } = await w.trail();
    expect(res.status).toBe(502);
    expect(sent).toHaveLength(2); // the refused one, and 0.3.0's
    expect(await w.served()).toBe(v3.id);
  });

  it('a push refused for it says the same, once', async () => {
    const w = await world();
    uploads.length = 0;
    refusals = [slow(deploymentRefFor(w.slug, w.v2.id))];
    const res = await w.deploy('0.4.0', 'g2');
    expect(res.status).toBe(422);
    expect(uploads).toHaveLength(1);
    const { detail } = (await res.json()) as { detail: string };
    expect(detail).toContain('takes too long to start');
    expect(detail).not.toContain('WfP');
  });
});
