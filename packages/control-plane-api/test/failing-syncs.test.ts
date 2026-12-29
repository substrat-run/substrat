import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox, type SweepRunInput } from '@substrat-run/kernel';
import {
  connectionId,
  moduleId,
  platformActorId,
  scopeId,
  tenantId,
  type FailingSyncReport,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { createControlPlaneApi, tenantTokenAuth, DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { readFailingSyncs } from '../src/failing-syncs.js';

/**
 * `GET /failing-syncs`: a connection or a schedule with no success for a day while it was
 * attempted. One world, one unit per case, the history planted by `at`.
 */
const SECRET = 'test-tenant-token-secret';
const staff = platformActorId.parse(ulid());
const acme = tenantId.parse(ulid());
const other = tenantId.parse(ulid());
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

describe('failing syncs', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let asAcme: Record<string, string>;
  const live = scopeId.parse(ulid());
  const archived = scopeId.parse(ulid());
  const ids: Record<string, string> = {};

  const read = async (headers: Record<string, string> = { [DEV_ACTOR_HEADER]: staff }, query = '') => {
    const res = await app.request(`/failing-syncs${query}`, { headers });
    expect(res.status).toBe(200);
    return (await res.json()) as FailingSyncReport;
  };
  const units = (report: FailingSyncReport) => report.entries.map((e) => e.unit).sort();

  const run = (entry: SweepRunInput) => host.admin.recordSweepRun(entry);
  const connect = async (key: string, tenant: TenantId, ownerScopeId?: ScopeId) => {
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(staff, {
      id,
      tenantId: tenant,
      vertical: 'shop-vert',
      provider: 'scrive',
      label: key,
      externalAccountRef: key,
      scopes: ['doc:send'],
      secret: { apiToken: 't' },
      ...(ownerScopeId ? { ownerScopeId } : {}),
    });
    return (ids[key] = id);
  };
  /** One sweep row per `[hoursAgo, outcome]`, oldest first. */
  const sweeps = async (key: string, tenant: TenantId, history: [number, SweepRunInput['outcome']][]) => {
    for (const [hours, outcome] of history) {
      await run({ kind: 'connector', unit: ids[key]!, connectionId: ids[key], tenantId: tenant, outcome, at: ago(hours), error: outcome === 'ok' ? null : `${outcome} ${hours}h ago` });
    }
  };
  /** A sweep that started. With no outcome row after it, the pass died in it. */
  const attempt = (key: string, hours: number) =>
    run({ kind: 'connector-attempt', unit: ids[key]!, connectionId: ids[key], outcome: 'started', tenantId: null, at: ago(hours) });
  const fires = async (scope: ScopeId, operation: string, history: [number, SweepRunInput['outcome']][]) => {
    for (const [hours, outcome] of history) {
      await run({ kind: 'schedule', unit: `${scope}:${operation}`, operation, tenantId: acme, scopeId: scope, outcome, at: ago(hours), error: outcome === 'failed' ? `boom ${hours}h ago` : null });
    }
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-failing-syncs-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, platformActorId.parse('01JZ00000000000000000000SV')),
      tenantTokenSecret: SECRET,
    });
    await host.admin.createTenant(staff, { id: acme, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: other, slug: 'other', name: 'Other' });
    for (const s of [live, archived]) await host.provisionScope(staff, { tenantId: acme, scopeId: s, vertical: 'shop-vert' });

    await connect('failing', acme);
    await sweeps('failing', acme, [[60, 'failed'], [50, 'ok'], [30, 'failed'], [10, 'failed'], [1, 'failed']]);
    await connect('recent', acme);
    await sweeps('recent', acme, [[30, 'ok'], [2, 'failed']]);
    await connect('paused', acme);
    await sweeps('paused', acme, [[30, 'failed'], [1, 'skipped']]);
    await connect('revoked', acme);
    await sweeps('revoked', acme, [[30, 'failed']]);
    await host.admin.revokeConnection(staff, connectionId.parse(ids.revoked));
    await connect('gone-app', acme, archived);
    await sweeps('gone-app', acme, [[30, 'failed']]);
    // Every attempt died with the pass: no outcome was ever written.
    await connect('crashing', other);
    await run({ kind: 'connector-attempt', unit: ids.crashing!, connectionId: ids.crashing, outcome: 'started', tenantId: null, at: ago(40) });

    // Skips between runs are the schedule not being due, not a success.
    await fires(live, 'm/failing', [[80, 'ok'], [30, 'failed'], [5, 'failed'], [1, 'skipped']]);
    await fires(live, 'm/recovered', [[30, 'failed'], [2, 'ok']]);
    await fires(live, 'm/dropped', [[30, 'failed']]);
    await fires(archived, 'm/failing', [[30, 'failed'], [1, 'skipped']]);
    await host.admin.archiveScope(staff, acme, archived);

    const minted = await app.request('/tenant-tokens', {
      method: 'POST',
      headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: acme }),
    });
    asAcme = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token };
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('names each sync with no success for a day, and nothing paused, revoked, archived, dropped or recovered', async () => {
    const report = await read();
    expect(units(report)).toEqual([ids.failing, ids.crashing, `${live}:m/failing`].sort());
    const byUnit = new Map(report.entries.map((e) => [e.unit, e]));
    // Since the first failure after the last success: the 60h one is before it.
    expect(byUnit.get(ids.failing!)).toMatchObject({ attempts: 3, reason: 'failed 1h ago', provider: 'scrive' });
    expect(Date.parse(byUnit.get(ids.failing!)!.since)).toBeLessThan(Date.now() - 29 * 3_600_000);
    expect(Date.parse(byUnit.get(ids.failing!)!.lastSuccessAt!)).toBeLessThan(Date.now() - 49 * 3_600_000);
    expect(byUnit.get(ids.crashing!)).toMatchObject({ attempts: 1, lastSuccessAt: null, reason: 'the sweep did not finish' });
    expect(byUnit.get(`${live}:m/failing`)).toMatchObject({ attempts: 2, scopeId: live, reason: 'boom 5h ago' });
  });

  it('answers a tenant credential with that tenant alone', async () => {
    expect(units(await read(asAcme, `?tenantId=${acme}`))).toEqual([ids.failing, `${live}:m/failing`].sort());
    expect((await app.request(`/failing-syncs?tenantId=${other}`, { headers: asAcme })).status).toBe(403);
  });

  it('reads nothing about schedules when only connections are asked for', async () => {
    expect(units(await read(asAcme, `?tenantId=${acme}&kind=connector`))).toEqual([ids.failing]);
    const asked: unknown[] = [];
    const admin = new Proxy(host.admin, {
      get: (target, p) => {
        const method = (Reflect.get(target, p) as (...a: unknown[]) => unknown).bind(target);
        return p === 'listSweepRuns' ? (...a: unknown[]) => (asked.push((a[1] as { kind: string }).kind), method(...a)) : method;
      },
    });
    await readFailingSyncs(admin, staff, { tenantId: acme, kind: 'connector' });
    expect(asked).not.toContain('schedule');
  });

  it('drops a schedule switched off since it was last attempted', async () => {
    const admin = new Proxy(host.admin, {
      get: (target, p) =>
        p === 'listSystemSwitches'
          ? async () => [{ tenantId: acme, scopeId: live, moduleId: moduleId.parse('@test/m'), position: 'off', at: ago(3) }]
          : (Reflect.get(target, p) as (...a: unknown[]) => unknown).bind(target),
    });
    const report = await readFailingSyncs(admin, staff, { tenantId: acme });
    expect(units(report)).toEqual([ids.failing]);
  });

  it('keeps the clock of a crash-looping connection when a retry finishes and fails', async () => {
    await connect('retried', other);
    await sweeps('retried', other, [[72, 'ok']]);
    await attempt('retried', 60);
    await attempt('retried', 50);
    // This one finished: its attempt and its outcome are one sweep.
    await attempt('retried', 0.2);
    await sweeps('retried', other, [[0.1, 'failed']]);
    // A pause lifted, and every sweep since died: the newest outcome is still the skip.
    await connect('resumed', other);
    await sweeps('resumed', other, [[40, 'skipped']]);
    await attempt('resumed', 30);
    const byUnit = new Map((await read()).entries.map((e) => [e.unit, e]));
    expect(byUnit.get(ids.retried!)).toMatchObject({ attempts: 3, reason: 'failed 0.1h ago' });
    expect(Date.parse(byUnit.get(ids.retried!)!.since)).toBeLessThan(Date.now() - 59 * 3_600_000);
    expect(byUnit.get(ids.resumed!)).toMatchObject({ attempts: 1 });
    await host.admin.revokeConnection(staff, connectionId.parse(ids.retried));
    await host.admin.revokeConnection(staff, connectionId.parse(ids.resumed));
  });

  it('counts a died sweep written later from its marker, with no attempt row for the sweep after it', async () => {
    // What the attempt marker writes: a row only for a sweep that died, carrying why, and none for the
    // retry that then finished and failed.
    await connect('marked', other);
    await sweeps('marked', other, [[72, 'ok']]);
    for (const hours of [60, 50]) {
      await run({ kind: 'connector-attempt', unit: ids.marked!, connectionId: ids.marked, outcome: 'started', tenantId: null, at: ago(hours), error: 'the pass running this sweep ended before it finished' });
    }
    await sweeps('marked', other, [[0.1, 'failed']]);
    const entry = (await read()).entries.find((e) => e.unit === ids.marked);
    expect(entry).toMatchObject({ attempts: 3, reason: 'failed 0.1h ago' });
    expect(Date.parse(entry!.since)).toBeLessThan(Date.now() - 59 * 3_600_000);
    await host.admin.revokeConnection(staff, connectionId.parse(ids.marked));
  });

  it('reads nothing of its own for a connection that succeeded within the day', async () => {
    let reads = 0;
    const admin = new Proxy(host.admin, {
      get: (target, p) => {
        const method = (Reflect.get(target, p) as (...a: unknown[]) => unknown).bind(target);
        return p === 'listSweepRuns' ? (...a: unknown[]) => ((reads += 1), method(...a)) : method;
      },
    });
    const cost = async () => {
      reads = 0;
      await readFailingSyncs(admin, staff, { tenantId: acme });
      return reads;
    };
    const before = await cost();
    for (const key of ['healthy-1', 'healthy-2', 'healthy-3']) {
      await connect(key, acme);
      await sweeps(key, acme, [[1, 'ok']]);
    }
    expect(await cost()).toBe(before);
  });

  it('still dates each schedule when the failures of all of them are more than one read holds', async () => {
    await fires(live, 'm/outage', [[40, 'failed'], [0.02, 'failed'], [0.01, 'failed']]);
    const report = await readFailingSyncs(host.admin, staff, { tenantId: acme, discovery: { pages: 1, pageSize: 2 } });
    const found = report.entries.find((e) => e.unit === `${live}:m/outage`);
    expect(report.truncated).toBe(true);
    expect(Date.parse(found!.since)).toBeLessThan(Date.now() - 39 * 3_600_000);
    await fires(live, 'm/outage', [[0, 'ok']]);
  });

  it('clears by itself on the next success', async () => {
    await sweeps('failing', acme, [[0, 'ok']]);
    await fires(live, 'm/failing', [[0, 'ok']]);
    expect(units(await read())).toEqual([ids.crashing]);
  });
});
