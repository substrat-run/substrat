import { env, runInDurableObject } from 'cloudflare:test';
import { base64url } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fleetRegionCredentials, fleetRegionSubmission, platformActorId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { fleetRegionRoutes, insertRegion } from '../src/fleet-regions.js';
import { publishRegionDirectories } from '../src/region-directory.js';
import { masterBinding, regionCredential, regionNodeCredentials } from '../src/region-credentials.js';
import { diskName, provisionForm, resourceName } from '../src/region-provision/plan.js';
import { RUN_LABEL, type ProviderClient, type ResourceSpec } from '../src/region-provision/provider.js';
import { ACCOUNT_SEES_NONE, NODES_NOT_BUILT, REVOKE_ATTEMPTS, stopRun, UNCERTAIN_CAP } from '../src/region-provision/run.js';
import { regionRunRoutes } from '../src/region-provision/routes.js';
import {
  alarm, cancel, confirm, CONFIRM_WITHIN_MS, INDEX, removeKeptRun, removeRegion, RUN_RECORD_VERSION, runsOf, submit, UNDO_HOLD_MS, undoRun, viewOf,
  type RegionRunsDeps, type RegionRunsDO, type RunView, type StoredRun,
} from '../src/region-provision/runs.js';
import { FakeCloud, NODE_START_DONE, PRICES } from './region-provision-fake.js';

/**
 * #4646: a region's runs on real Durable Object storage and the registry's D1, over the fake provider.
 * Each test takes its own region id, so its own object; the index object is shared.
 */
declare const __REGION_DDL__: string;
const TOKEN = 'cloud-token-run-7c1e94d2b8';
const UNDO_TOKEN = 'cloud-token-undo-3f6a20c9e1';
/** A second run, and its undo, each get a token of their own, as a person would make. */
const TOKEN_2 = 'cloud-token-run-9a04d6e3c5';
const UNDO_TOKEN_2 = 'cloud-token-undo-6b1f8e2d47';
const actor = platformActorId.parse(ulid());
const bindings = { [masterBinding]: JSON.stringify({ version: 1, key: base64url.encode(crypto.getRandomValues(new Uint8Array(32))) }) };
const START = Date.parse('2026-12-26T10:00:00Z');
/** Each region its own deploy key, since register refuses one another region's record holds. */
const deployKeyOf = (regionId: string) => (regionId.replace(/[^A-Za-z0-9_-]/g, '') + 'A'.repeat(42)).slice(0, 42) + 'E';
const formFor = (regionId: string, ceilingMonthly = '60', deployPublicKey = deployKeyOf(regionId)) =>
  provisionForm.parse({ regionId, zone: 'zone-1', baseDomain: `${regionId}.example.test`, ceilingMonthly, deployPublicKey, nodeBundle: { version: '2026.12.27-1', sha256: 'a'.repeat(64) } });

const written: string[] = [];
const consoleSpies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((m) =>
  vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void written.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))),
);
afterAll(() => consoleSpies.forEach((s) => s.mockRestore()));

beforeAll(async () => {
  const db = env.AUTH_DB;
  await db.batch(__REGION_DDL__.split(';').filter((sql) => sql.trim()).map((sql) => db.prepare(sql)));
});

type Storage = DurableObjectStorage;
const ns = () => (env as unknown as { REGION_RUNS: DurableObjectNamespace<RegionRunsDO> }).REGION_RUNS;
const inObject = <T>(name: string, fn: (storage: Storage) => Promise<T>): Promise<T> =>
  runInDurableObject(ns().get(ns().idFromName(name)), async (_o, state) => fn(state.storage));

function world(options: { echoToken?: boolean } = {}) {
  const cloud = new FakeCloud({ prices: PRICES, ...(options.echoToken ? { echoToken: true } : {}) });
  const secrets: string[] = [];
  /** Called as a step reaches the provider: just before a create, and before a labelled list. */
  const hooks: { beforeCreate?: (spec: ResourceSpec) => Promise<void>; beforeList?: () => Promise<void>; beforePrices?: () => Promise<void> } = {};
  const clock = { t: START };
  const logs: Record<string, unknown>[] = [];
  const alarms: number[] = [];
  const answers: unknown[] = [];
  const deps: RegionRunsDeps = {
    bindings,
    db: env.AUTH_DB,
    provider: (token) => {
      const client = cloud.as(token);
      return {
        ...client,
        prices: async (zone) => {
          await hooks.beforePrices?.();
          return client.prices(zone);
        },
        labelled: async (kind, runId) => {
          await hooks.beforeList?.();
          return client.labelled(kind, runId);
        },
        create: async (spec) => {
          await hooks.beforeCreate?.(spec);
          const made = await client.create(spec);
          if (made.secret) secrets.push(made.secret);
          return made;
        },
      } satisfies ProviderClient;
    },
    now: () => new Date(clock.t),
    log: (line) => void logs.push(line),
    setAlarm: async (at) => void alarms.push(at),
    index: async (regionId) => ns().get(ns().idFromName(INDEX)).indexRegion(regionId),
    settle: { ms: 60_000, lists: 3 },
    // The node-start steps are not built; these tests stand them in as done, to reach the steps after them.
    nodeStart: NODE_START_DONE,
  };
  /** Keep every answer: the token search reads them too. */
  const kept = <T>(a: T): T => (answers.push(a), a);
  return { cloud, secrets, hooks, clock, logs, alarms, answers, deps, kept };
}
type World = ReturnType<typeof world>;
/** An undo's token, as a person states it: it expires in an hour. */
const soon = (w: World) => new Date(w.clock.t + 3600_000).toISOString();

const submitted = async (storage: Storage, w: World, regionId: string, tokenExpiresAt = new Date(START + 2 * 3600_000).toISOString(), token = TOKEN) => {
  const answer = w.kept(await submit(storage, w.deps, { form: formFor(regionId), token, tokenExpiresAt, actor }));
  if (!answer.ok) throw new Error(`submit refused: ${answer.detail}`);
  return answer.run;
};

const runOf = async (storage: Storage, runId: string): Promise<RunView> => (await runsOf(storage)).find((r): r is RunView => r.runId === runId && 'status' in r)!;

/** One alarm per 30 s of clock until the run is no longer running. */
async function drive(storage: Storage, w: World, runId: string, until?: (run: RunView) => boolean): Promise<RunView> {
  for (let i = 0; i < 200; i++) {
    const run = await runOf(storage, runId);
    if (run.status !== 'running' || until?.(run)) return run;
    await alarm(storage, w.deps);
    w.clock.t += 30_000;
  }
  throw new Error('the run did not finish');
}

const stepIds = async (storage: Storage, runId: string): Promise<Record<string, string | undefined>> =>
  Object.fromEntries((await storage.get<StoredRun>(`run:${runId}`))!.record.steps.map((s) => [s.key, s.id]));

const entries = async (storage: Storage) => Object.fromEntries(await storage.list());
const sealedLeft = async (storage: Storage, runId: string) => {
  const all = await entries(storage);
  return {
    token: `token:${runId}` in all,
    secrets: Object.entries(all).filter(([k, v]) => k.startsWith(`key:${runId}:`) && (v as { sealed?: string }).sealed).length,
  };
};

describe('a run, from submit to the registry', () => {
  it('records the region in the index before anything, registers it with the deploy key, and keeps no token or secret at the end', async () => {
    const w = world();
    const regionId = 'run-full';
    await inObject(regionId, async (storage) => {
      const longLived = await submit(storage, w.deps, { form: formFor(regionId), token: TOKEN, tokenExpiresAt: new Date(START + 25 * 3600_000).toISOString(), actor });
      expect(longLived).toMatchObject({ ok: false, status: 400, detail: expect.stringMatching(/longer than a day/) });
      const planned = await submitted(storage, w, regionId);
      expect(await ns().get(ns().idFromName(INDEX)).regions()).toContain(regionId);
      expect(planned).toMatchObject({ status: 'planned', plan: { totalMonthly: '57.416', currency: 'EUR', taxIncluded: false } });
      expect(w.kept(await confirm(storage, w.deps, planned.runId, actor))).toMatchObject({ ok: true, run: { status: 'running' } });
      const run = await drive(storage, w, planned.runId);
      expect(run.status).toBe('done');
      expect(w.cloud.revoked.has(TOKEN)).toBe(true);
      expect(w.cloud.duplicates).toEqual([]);
      expect(await sealedLeft(storage, planned.runId)).toEqual({ token: false, secrets: 0 });
      const credential = JSON.parse((await regionCredential(env.AUTH_DB, bindings, regionId, 'bucket', 'UNUSED'))!);
      const deployKey = (await stepIds(storage, planned.runId))['key-deploy'];
      expect(credential).toMatchObject({ keyId: deployKey, publicKey: deployKeyOf(regionId), bucket: resourceName(planned.runId, 'bucket') });
      expect(w.secrets).toContain(credential.secret);
      // The deploy reader hands out nothing of the nodes', and the nodes' reader nothing of the deploy key.
      expect(Object.keys(credential)).not.toEqual(expect.arrayContaining(['nodeKeyId']));
      expect(Object.keys(credential).filter((k) => /node|cluster/i.test(k))).toEqual([]);
      const forNodes = await regionNodeCredentials(env.AUTH_DB, bindings, regionId);
      if (!forNodes.ok) throw new Error(`no node credentials: ${forNodes.missing.join(', ')}`);
      expect(forNodes).toMatchObject({ nodeKeyId: (await stepIds(storage, planned.runId))['key-nodes'], bucket: credential.bucket, endpoint: credential.endpoint });
      expect(w.secrets).toContain(forNodes.nodeSecret);
      expect(forNodes.nodeSecret).not.toBe(credential.secret);
      expect(forNodes.clusterKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const handed = JSON.stringify(forNodes);
      for (const deployValue of [credential.secret, credential.keyId, deployKeyOf(regionId)]) expect(handed).not.toContain(deployValue);
      const nodes = await env.AUTH_DB.prepare('SELECT node_id FROM fleet_region_nodes WHERE region_id = ? ORDER BY node_id').bind(regionId).all<{ node_id: string }>();
      expect(nodes.results.map((n) => n.node_id)).toEqual([resourceName(planned.runId, 'server-1'), resourceName(planned.runId, 'server-2')]);
      // The registry gets the bucket's own region, the one each node's boot data signs with, never the zone.
      const row = await env.AUTH_DB.prepare('SELECT zone, bucket_region FROM fleet_regions WHERE id = ?').bind(regionId).first<{ zone: string; bucket_region: string }>();
      const boot = JSON.parse(w.cloud.userData.get(resourceName(planned.runId, 'server-1'))!.at(-1)!) as { bucketRegion: string };
      expect(boot.bucketRegion).not.toBe(row!.zone);
      expect(row!.bucket_region).toBe(boot.bucketRegion);
      expect(credential.bucketRegion).toBe(boot.bucketRegion);
      // A region that is registered is not provisioned again.
      expect(await submit(storage, w.deps, { form: formFor(regionId), token: TOKEN, tokenExpiresAt: new Date(START + 2 * 3600_000).toISOString(), actor })).toMatchObject({ ok: false, status: 409 });
    });
  });
});

/** A region's record as a first register wrote it, before the run's own register step comes round. */
async function registeredFirst(regionId: string, bucket: string, deployPublicKey: string, nodeSecrets: { nodeKeyId?: string; nodeSecret?: string; clusterKey?: string }) {
  const submission = fleetRegionSubmission.parse({
    id: regionId, provider: 'example', zone: 'zone-1', bucket, bucketRegion: 'zone-1', endpoint: `https://${regionId}.first.example.test`,
    baseDomain: `${regionId}.first.example.test`, nodes: [],
    credentials: { keyId: 'first-deploy-key', secret: 'first-deploy-secret-0123456789', publicKey: deployPublicKey, platformSecret: 'R'.repeat(43), fleetPrefix: 'fleet/v1' },
  });
  expect(await insertRegion(env.AUTH_DB, bindings, submission, actor, nodeSecrets)).toBe('inserted');
}

describe('the nodes\' sealed keys (CHECKPOINT: stored credential shape)', () => {
  const FIRST_CLUSTER_KEY = 'C'.repeat(42) + 'A';

  it('a register retried over its own first record goes through and keeps the first values', async () => {
    const w = world();
    const regionId = 'run-register-retry';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.status !== 'done')?.key === 'register');
      const nodeKeyId = (await stepIds(storage, runId))['key-nodes']!;
      await registeredFirst(regionId, resourceName(runId, 'bucket'), deployKeyOf(regionId), { nodeKeyId, nodeSecret: 'first-node-secret-0123456789', clusterKey: FIRST_CLUSTER_KEY });
      const done = await drive(storage, w, runId);
      expect(done).toMatchObject({ status: 'done' });
      // The view says how the token ended, on the revoke step alone: no other step's outcome (provider ids) is shown.
      expect(done.steps.filter((s) => 'outcome' in s)).toEqual([expect.objectContaining({ key: 'revoke', outcome: 'revoked' })]);
      expect(await regionNodeCredentials(env.AUTH_DB, bindings, regionId)).toMatchObject({
        ok: true, nodeKeyId, nodeSecret: 'first-node-secret-0123456789', clusterKey: FIRST_CLUSTER_KEY, endpoint: `https://${regionId}.first.example.test`,
      });
    });
  });

  it('a register whose record does not read back with the run\'s nodes\' key is not done, and the secrets still go at the stop', async () => {
    const w = world();
    const regionId = 'run-register-readback';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.status !== 'done')?.key === 'register');
      // A record from before the node fields: it opens, and says what it lacks.
      await registeredFirst(regionId, resourceName(runId, 'bucket'), deployKeyOf(regionId), {});
      expect(await regionNodeCredentials(env.AUTH_DB, bindings, regionId)).toEqual({ ok: false, missing: ['node key', 'cluster key'] });
      expect(JSON.parse((await regionCredential(env.AUTH_DB, bindings, regionId, 'bucket', 'UNUSED'))!)).toMatchObject({ keyId: 'first-deploy-key' });
      const ended = await drive(storage, w, runId);
      expect(ended.steps.find((s) => s.key === 'register')?.status).not.toBe('done');
      expect(ended).toMatchObject({ status: 'stopped', reason: expect.stringMatching(/does not hold its node key or cluster key/) });
      expect(await sealedLeft(storage, runId)).toEqual({ token: false, secrets: 0 });
    });
  });

  it('a register refuses a deploy public key another region\'s record holds', async () => {
    const w = world();
    const regionId = 'run-register-shared-key';
    const shared = deployKeyOf('run-register-key-holder');
    await registeredFirst('run-register-key-holder', 'holder-bucket', shared, { clusterKey: FIRST_CLUSTER_KEY });
    await inObject(regionId, async (storage) => {
      const answer = w.kept(await submit(storage, w.deps, { form: formFor(regionId, '60', shared), token: TOKEN, tokenExpiresAt: new Date(START + 2 * 3600_000).toISOString(), actor }));
      if (!answer.ok) throw new Error(answer.detail);
      await confirm(storage, w.deps, answer.run.runId, actor);
      const ended = await drive(storage, w, answer.run.runId);
      expect(ended).toMatchObject({ status: 'stopped', reason: expect.stringMatching(/region run-register-key-holder already holds this deploy public key/) });
      expect(await env.AUTH_DB.prepare('SELECT id FROM fleet_regions WHERE id = ?').bind(regionId).first()).toBeNull();
    });
  });
});

describe('the nodes\' sealed keys, held by the shape and by the run (CHECKPOINT: stored credential shape)', () => {
  it('a register meeting a record for its id and bucket that holds ANOTHER nodes\' key is not done, names the region and no value, and keeps that record', async () => {
    const w = world();
    const regionId = 'run-register-other-key';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.status !== 'done')?.key === 'register');
      const mine = (await stepIds(storage, runId))['key-nodes']!;
      await registeredFirst(regionId, resourceName(runId, 'bucket'), deployKeyOf(regionId), { nodeKeyId: 'another-runs-node-key', nodeSecret: 'another-runs-node-secret-0123', clusterKey: 'K'.repeat(42) + 'A' });
      const ended = await drive(storage, w, runId);
      expect(ended.steps.find((s) => s.key === 'register')?.status).not.toBe('done');
      expect(ended).toMatchObject({ status: 'stopped', reason: expect.stringContaining(`region ${regionId}'s credential record holds another nodes' key than this run made`) });
      for (const value of ['another-runs-node-key', 'another-runs-node-secret-0123', 'K'.repeat(42), mine]) expect(ended.reason).not.toContain(value);
      expect(await regionNodeCredentials(env.AUTH_DB, bindings, regionId)).toMatchObject({ ok: true, nodeKeyId: 'another-runs-node-key' });
    });
  });

  it('refuses a registration while another region\'s record cannot be read, naming that region: unknown is not "no duplicate"', async () => {
    await registeredFirst('reg-unreadable', 'unreadable-bucket', deployKeyOf('reg-unreadable'), {});
    const row = await env.AUTH_DB.prepare('SELECT ciphertext FROM fleet_region_credentials WHERE region_id = ?').bind('reg-unreadable').first<{ ciphertext: string }>();
    await env.AUTH_DB.prepare('UPDATE fleet_region_credentials SET ciphertext = ? WHERE region_id = ?').bind('damaged', 'reg-unreadable').run();
    try {
      const submission = fleetRegionSubmission.parse({
        id: 'reg-after-unreadable', provider: 'example', zone: 'zone-1', bucket: 'after-bucket', bucketRegion: 'zone-1', endpoint: 'https://after.example.test',
        baseDomain: 'after.example.test', nodes: [],
        credentials: { keyId: 'k', secret: 'secret-0123456789', publicKey: deployKeyOf('reg-after-unreadable'), platformSecret: 'R'.repeat(43) },
      });
      expect(await insertRegion(env.AUTH_DB, bindings, submission, actor)).toEqual({ refused: "region reg-unreadable's record cannot be read, so whether it holds this deploy public key is not known: the registration is refused" });
      expect(await env.AUTH_DB.prepare('SELECT id FROM fleet_regions WHERE id = ?').bind('reg-after-unreadable').first()).toBeNull();
    } finally {
      await env.AUTH_DB.prepare('UPDATE fleet_region_credentials SET ciphertext = ? WHERE region_id = ?').bind(row!.ciphertext, 'reg-unreadable').run();
    }
  });

  it('two registrations of one deploy key at once: the one written first keeps it, the later one takes back only its own rows', async () => {
    const key = deployKeyOf('reg-race');
    const submissionOf = (id: string) => fleetRegionSubmission.parse({
      id, provider: 'example', zone: 'zone-1', bucket: `${id}-bucket`, bucketRegion: 'zone-1', endpoint: `https://${id}.example.test`,
      baseDomain: `${id}.example.test`, nodes: ['node-a'],
      credentials: { keyId: 'k', secret: 'secret-0123456789', publicKey: key, platformSecret: 'R'.repeat(43) },
    });
    // The other registration lands between this one's first check and its insert.
    let raced = false;
    const racing = { prepare: (sql: string) => env.AUTH_DB.prepare(sql), batch: async (statements: D1PreparedStatement[]) => {
      if (raced) return env.AUTH_DB.batch(statements);
      raced = true;
      expect(await insertRegion(env.AUTH_DB, bindings, submissionOf('reg-race-first'), actor)).toBe('inserted');
      const results = await env.AUTH_DB.batch(statements);
      // A publication pass reaches both before the later one looks again.
      await env.AUTH_DB.prepare("INSERT INTO fleet_region_status (region_id, accepted_pass_at) VALUES ('reg-race-first', '2026-01-01T00:00:00.000Z'), ('reg-race-later', '2026-01-01T00:00:00.000Z')").run();
      return results;
    } } as unknown as D1Database;
    expect(await insertRegion(racing, bindings, submissionOf('reg-race-later'), actor)).toEqual({ refused: 'region reg-race-first already holds this deploy public key: each region needs its own' });
    for (const table of ['fleet_regions WHERE id', 'fleet_region_nodes WHERE region_id', 'fleet_region_credentials WHERE region_id', 'fleet_region_status WHERE region_id']) {
      expect(await env.AUTH_DB.prepare(`SELECT count(*) AS n FROM ${table} = ?`).bind('reg-race-later').first<{ n: number }>()).toEqual({ n: 0 });
      expect(await env.AUTH_DB.prepare(`SELECT count(*) AS n FROM ${table} = ?`).bind('reg-race-first').first<{ n: number }>()).toEqual({ n: 1 });
    }
  });

  describe('a run\'s retry over rows an earlier attempt wrote has the after-insert rule run again', () => {
    const KEY = deployKeyOf('reg-retry-holder');
    const submissionOf = (id: string, bucket = `${id}-bucket`) => fleetRegionSubmission.parse({
      id, provider: 'example', zone: 'zone-1', bucket, bucketRegion: 'zone-1', endpoint: `https://${id}.example.test`,
      baseDomain: `${id}.example.test`, nodes: ['node-a'],
      credentials: { keyId: 'k', secret: 'secret-0123456789', publicKey: KEY, platformSecret: 'R'.repeat(43), fleetPrefix: 'fleet/v1' },
    });
    const secretsOf = (nodeKeyId: string) => ({ nodeKeyId, nodeSecret: 'node-secret-0123456789', clusterKey: 'C'.repeat(42) + 'A' });
    const counts = async (id: string) => Promise.all(['fleet_regions WHERE id', 'fleet_region_nodes WHERE region_id', 'fleet_region_credentials WHERE region_id']
      .map(async (table) => (await env.AUTH_DB.prepare(`SELECT count(*) AS n FROM ${table} = ?`).bind(id).first<{ n: number }>())!.n));
    // An attempt that wrote its rows and stopped before the rule: the other-holder check sees nothing.
    const blind = { prepare: (sql: string) => sql.includes('region_id != ?')
      ? { bind: () => ({ all: async () => ({ results: [] }) }) } : env.AUTH_DB.prepare(sql), batch: (s: D1PreparedStatement[]) => env.AUTH_DB.batch(s) } as unknown as D1Database;
    beforeAll(async () => {
      expect(await insertRegion(env.AUTH_DB, bindings, submissionOf('reg-retry-holder'), actor, secretsOf('holder-node-key'))).toBe('inserted');
    });

    it('rows an attempt left before the rule are taken back on the retry, and the earlier holder is untouched', async () => {
      expect(await insertRegion(blind, bindings, submissionOf('reg-retry-crashed'), actor, secretsOf('crashed-node-key'))).toBe('inserted');
      expect(await insertRegion(env.AUTH_DB, bindings, submissionOf('reg-retry-crashed'), actor, { ...secretsOf('crashed-node-key'), nodeSecret: 'retry-node-secret-0123' }))
        .toEqual({ refused: 'region reg-retry-holder already holds this deploy public key: each region needs its own' });
      expect(await counts('reg-retry-crashed')).toEqual([0, 0, 0]);
      expect(await counts('reg-retry-holder')).toEqual([1, 1, 1]);
    });

    it('an after-insert check that throws once leaves the rows, and the retry takes them back', async () => {
      let thrown = false;
      const flaky = { prepare: (sql: string) => {
        if (sql.includes('region_id != ?') && !thrown && inserted) { thrown = true; throw new Error('D1 unavailable'); }
        return env.AUTH_DB.prepare(sql);
      }, batch: async (s: D1PreparedStatement[]) => { const r = await env.AUTH_DB.batch(s); inserted = true; return r; } } as unknown as D1Database;
      let inserted = false;
      // The check before the insert is blind too, as on an attempt racing the holder's registration.
      const first = { prepare: (sql: string) => (inserted ? flaky : blind).prepare(sql), batch: (s: D1PreparedStatement[]) => flaky.batch(s) } as unknown as D1Database;
      await expect(insertRegion(first, bindings, submissionOf('reg-retry-flaky'), actor, secretsOf('flaky-node-key'))).rejects.toThrow('D1 unavailable');
      expect(await counts('reg-retry-flaky')).toEqual([1, 1, 1]);
      expect(await insertRegion(env.AUTH_DB, bindings, submissionOf('reg-retry-flaky'), actor, secretsOf('flaky-node-key')))
        .toEqual({ refused: 'region reg-retry-holder already holds this deploy public key: each region needs its own' });
      expect(await counts('reg-retry-flaky')).toEqual([0, 0, 0]);
      expect(await counts('reg-retry-holder')).toEqual([1, 1, 1]);
    });

    it('a row under the id with another nodes\' key or another bucket is not the run\'s, and is never deleted', async () => {
      expect(await insertRegion(blind, bindings, submissionOf('reg-retry-foreign-key'), actor, secretsOf('someone-elses-node-key'))).toBe('inserted');
      expect(await insertRegion(env.AUTH_DB, bindings, submissionOf('reg-retry-foreign-key'), actor, secretsOf('this-runs-node-key'))).toMatchObject({ refused: expect.any(String) });
      expect(await counts('reg-retry-foreign-key')).toEqual([1, 1, 1]);
      expect(await insertRegion(blind, bindings, submissionOf('reg-retry-foreign-bucket', 'another-bucket'), actor, secretsOf('bucket-node-key'))).toBe('inserted');
      expect(await insertRegion(env.AUTH_DB, bindings, submissionOf('reg-retry-foreign-bucket'), actor, secretsOf('bucket-node-key'))).toMatchObject({ refused: expect.any(String) });
      expect(await counts('reg-retry-foreign-bucket')).toEqual([1, 1, 1]);
      expect(await counts('reg-retry-holder')).toEqual([1, 1, 1]);
    });

    it('on the insert\'s conflict too: an own row is judged by the rule, another\'s is a conflict and kept', async () => {
      const key = deployKeyOf('reg-conflict-own');
      const own = (id: string) => fleetRegionSubmission.parse({ ...submissionOf(id), credentials: { ...submissionOf(id).credentials!, publicKey: key } });
      expect(await insertRegion(env.AUTH_DB, bindings, own('reg-conflict-own'), actor, secretsOf('own-node-key'))).toBe('inserted');
      expect(await insertRegion(env.AUTH_DB, bindings, own('reg-conflict-own'), actor, secretsOf('own-node-key'))).toBe('conflict');
      expect(await insertRegion(env.AUTH_DB, bindings, own('reg-conflict-own'), actor, secretsOf('not-this-node-key'))).toBe('conflict');
      // Another region's record turns unreadable between the check before the insert and the insert itself.
      const row = await env.AUTH_DB.prepare('SELECT ciphertext FROM fleet_region_credentials WHERE region_id = ?').bind('reg-retry-holder').first<{ ciphertext: string }>();
      const damaged = async (nodeKeyId: string) => {
        const damaging = { prepare: (sql: string) => env.AUTH_DB.prepare(sql), batch: async (s: D1PreparedStatement[]) => {
          await env.AUTH_DB.prepare('UPDATE fleet_region_credentials SET ciphertext = ? WHERE region_id = ?').bind('damaged', 'reg-retry-holder').run();
          return env.AUTH_DB.batch(s);
        } } as unknown as D1Database;
        try {
          return await insertRegion(damaging, bindings, own('reg-conflict-own'), actor, secretsOf(nodeKeyId));
        } finally {
          await env.AUTH_DB.prepare('UPDATE fleet_region_credentials SET ciphertext = ? WHERE region_id = ?').bind(row!.ciphertext, 'reg-retry-holder').run();
        }
      };
      expect(await damaged('not-this-node-key')).toBe('conflict');
      expect(await counts('reg-conflict-own')).toEqual([1, 1, 1]);
      expect(await damaged('own-node-key')).toMatchObject({ refused: expect.stringContaining('reg-retry-holder') });
      expect(await counts('reg-conflict-own')).toEqual([0, 0, 0]);
    });
  });

  it('seals a different random cluster key for each run', async () => {
    const keys: string[] = [];
    for (const regionId of ['run-cluster-key-a', 'run-cluster-key-b']) {
      const w = world();
      await inObject(regionId, async (storage) => {
        const { runId } = await submitted(storage, w, regionId);
        await confirm(storage, w.deps, runId, actor);
        expect(await drive(storage, w, runId)).toMatchObject({ status: 'done' });
      });
      const read = await regionNodeCredentials(env.AUTH_DB, bindings, regionId);
      if (!read.ok) throw new Error(read.missing.join(', '));
      keys.push(read.clusterKey);
      // The nodes' bucket address carries the prefix both users' policies are held inside.
      expect(read.bucketAddress).toBe(`s3://${read.bucket}/fleet`);
    }
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('gives the nodes no bucket address for a record without the prefix a run registers, and says so', async () => {
    for (const [regionId, fleetPrefix] of [['reg-no-prefix', undefined], ['reg-other-prefix', 'regions/test']] as const) {
      const submission = fleetRegionSubmission.parse({
        id: regionId, provider: 'example', zone: 'zone-1', bucket: `${regionId}-bucket`, bucketRegion: 'zone-1', endpoint: `https://${regionId}.example.test`,
        baseDomain: `${regionId}.example.test`, nodes: [],
        credentials: { keyId: 'k', secret: 'secret-0123456789', publicKey: deployKeyOf(regionId), platformSecret: 'R'.repeat(43), ...(fleetPrefix ? { fleetPrefix } : {}) },
      });
      expect(await insertRegion(env.AUTH_DB, bindings, submission, actor, { nodeKeyId: 'id', nodeSecret: 'secret-0123456789', clusterKey: 'C'.repeat(42) + 'A' })).toBe('inserted');
      expect(await regionNodeCredentials(env.AUTH_DB, bindings, regionId)).toEqual({ ok: false, missing: ['bucket prefix'] });
    }
  });

  it('a reader from before the node fields refuses such a record rather than misreading it, naming the fields and no value', () => {
    // The strict shape an older control plane opens every record with: it fails closed on a record a run sealed.
    const sealed = { keyId: 'k', secret: 'secret-0123456789', publicKey: deployKeyOf('reg-older-reader'), platformSecret: 'R'.repeat(43), fleetPrefix: 'fleet/v1',
      nodeKeyId: 'node-key-id', nodeSecret: 'node-secret-0123456789', clusterKey: 'C'.repeat(42) + 'A' };
    const read = fleetRegionCredentials.safeParse(sealed);
    expect(read.success).toBe(false);
    expect(read.error!.issues).toEqual([expect.objectContaining({ code: 'unrecognized_keys', keys: ['nodeKeyId', 'nodeSecret', 'clusterKey'] })]);
    expect(JSON.stringify(read.error!.issues)).not.toMatch(/node-secret-0123456789|C{42}A/);
  });

  it('refuses to seal a node key id without its secret, or a cluster key that is not 43 characters', async () => {
    const submissionOf = (id: string) => fleetRegionSubmission.parse({
      id, provider: 'example', zone: 'zone-1', bucket: `${id}-bucket`, bucketRegion: 'zone-1', endpoint: `https://${id}.example.test`,
      baseDomain: `${id}.example.test`, nodes: [],
      credentials: { keyId: 'k', secret: 'secret-0123456789', publicKey: deployKeyOf(id), platformSecret: 'R'.repeat(43) },
    });
    expect(await insertRegion(env.AUTH_DB, bindings, submissionOf('reg-seal-pair'), actor, { nodeKeyId: 'only-the-id' })).toBe('unsealable');
    expect(await insertRegion(env.AUTH_DB, bindings, submissionOf('reg-seal-short'), actor, { clusterKey: 'C'.repeat(42) })).toBe('unsealable');
    expect(await insertRegion(env.AUTH_DB, bindings, submissionOf('reg-seal-long'), actor, { clusterKey: 'C'.repeat(44) })).toBe('unsealable');
    expect(await insertRegion(env.AUTH_DB, bindings, submissionOf('reg-seal-ok'), actor, { nodeKeyId: 'id', nodeSecret: 'secret-0123456789', clusterKey: 'C'.repeat(42) + 'A' })).toBe('inserted');
  });
});

describe('a run stored as version 1', () => {
  it('is read as its own, undone, and written back as the current version', async () => {
    const w = world();
    await inObject('run-version-1', async (storage) => {
      const { runId } = await submitted(storage, w, 'run-version-1');
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'network')?.status === 'done');
      w.kept(await cancel(storage, w.deps, runId, actor));
      await storage.put(`run:${runId}`, { ...(await storage.get<StoredRun>(`run:${runId}`))!, version: 1 });
      expect(RUN_RECORD_VERSION).toBe(2);
      expect((await runsOf(storage))[0]).toMatchObject({ runId, status: 'stopped' });
      expect(w.kept(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor }))).toMatchObject({ ok: true });
      expect((await storage.get<StoredRun>(`run:${runId}`))!.version).toBe(2);
    });
  });
});

describe('a backup an undo kept', () => {
  it('is carried in the run\'s last undo and read again by id by the next one', async () => {
    const w = world();
    await inObject('run-backup-carried', async (storage) => {
      const { runId } = await submitted(storage, w, 'run-backup-carried');
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'firewall-1')?.status === 'done');
      await cancel(storage, w.deps, runId, actor);
      const disk = w.cloud.resources.find((r) => r.kind === 'disk')!;
      w.cloud.resources.splice(w.cloud.resources.indexOf(disk), 1, { ...disk, backups: ['backup-of-a-person'] });
      // The first undo does not finish (the network's removal fails), so the run stays stopped for the next one.
      const network = `remove:${(await stepIds(storage, runId)).network!}`;
      w.cloud.failAlways.add(network);
      const first = w.kept(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor }));
      expect(first).toMatchObject({ ok: true, run: { status: 'stopped' }, outcome: { keptBackups: [{ id: 'backup-of-a-person', of: disk.name }] } });
      w.cloud.failAlways.delete(network);
      w.cloud.plant({ kind: 'disk', id: 'backup-of-a-person', name: 'a backup', labels: {}, usage: 'backup', sizeGb: 50 });
      const second = w.kept(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN_2, tokenExpiresAt: soon(w), actor, deleteBucket: true }));
      expect(second).toMatchObject({
        ok: true,
        outcome: { keptBackups: [{ id: 'backup-of-a-person', of: disk.name }], left: expect.arrayContaining([expect.objectContaining({ id: 'backup-of-a-person', reason: expect.stringContaining('an earlier undo kept') })]) },
      });
    });
  });
});

describe('a later pass over what an undo kept', () => {
  it('is refused until the run is undone; removes the kept bucket and storage once empty, keeping the run undone; and refuses an undo that recorded no ids', async () => {
    const w = world();
    await inObject('run-kept-pass', async (storage) => {
      const { runId } = await submitted(storage, w, 'run-kept-pass');
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'firewall-1')?.status === 'done');
      await cancel(storage, w.deps, runId, actor);
      expect(await removeKeptRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor })).toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/not undone/) });
      const bucket = w.cloud.resources.find((r) => r.kind === 'bucket')!;
      w.cloud.objects.set(bucket.id, 4);
      const undone = w.kept(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true }));
      expect(undone).toMatchObject({ ok: true, run: { status: 'undone' }, outcome: { kept: 2, token: 'revoked', keptItems: [expect.objectContaining({ kind: 'bucket', holdsData: { objects: 4 } }), expect.objectContaining({ kind: 'storage' })] } });
      w.cloud.objects.set(bucket.id, 0);
      const cleared = w.kept(await removeKeptRun(storage, w.deps, runId, { token: UNDO_TOKEN_2, tokenExpiresAt: soon(w), actor }));
      expect(cleared).toMatchObject({ ok: true, run: { status: 'undone' }, outcome: { removed: 2, failed: [], token: 'revoked' } });
      expect(w.cloud.resources.filter((r) => r.kind === 'storage' || r.kind === 'bucket')).toEqual([]);
      const stored = (await storage.get<{ kept: number; lastUndo: { keptItems: unknown[]; keptPass: unknown } }>(`run:${runId}`))!;
      expect(stored).toMatchObject({ kept: 0, lastUndo: { keptItems: [], keptPass: expect.objectContaining({ removed: 2 }) } });
      // An undo stored before kept things were recorded by id: nothing to remove by id, a person looks.
      await storage.put(`run:${runId}`, { ...stored, kept: 2, lastUndo: { ...stored.lastUndo, keptItems: undefined } });
      expect(await removeKeptRun(storage, w.deps, runId, { token: UNDO_TOKEN_2, tokenExpiresAt: soon(w), actor })).toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/did not record what it kept by id/) });
    });
  });
});

describe('undo and the registry (D)', () => {
  it('refuses while the registry holds the region the run registered, though the revoke step keeps failing; goes on once the registry does not', async () => {
    const w = world();
    const regionId = 'run-registered';
    await inObject(regionId, async (storage) => {
      w.cloud.failAlways.add('revoke');
      const planned = await submitted(storage, w, regionId);
      expect(w.kept(await confirm(storage, w.deps, planned.runId, actor))).toMatchObject({ ok: true });
      const running = await drive(storage, w, planned.runId, (r) => (r.steps.find((s) => s.key === 'revoke')?.attempts ?? 0) >= 2);
      expect(running).toMatchObject({ status: 'running', steps: expect.arrayContaining([expect.objectContaining({ key: 'register', status: 'done' })]) });
      const refused = w.kept(await undoRun(storage, w.deps, planned.runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true }));
      expect(refused).toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/registry holds region run-registered as run .* registered it/) });
      expect(w.cloud.count('server', planned.runId)).toBe(2);
      // The region taken out of the registry (as removing a region does first): the undo now goes on.
      await env.AUTH_DB.batch(['fleet_region_credentials', 'fleet_region_nodes'].map((t) => env.AUTH_DB.prepare(`DELETE FROM ${t} WHERE region_id = ?`).bind(regionId))
        .concat(env.AUTH_DB.prepare('DELETE FROM fleet_regions WHERE id = ?').bind(regionId)));
      w.cloud.failAlways.delete('revoke');
      const undone = w.kept(await undoRun(storage, w.deps, planned.runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true }));
      expect(undone).toMatchObject({ ok: true, outcome: { failed: [], remaining: 0, token: 'revoked' }, run: { status: 'undone' } });
      expect(w.cloud.count('server', planned.runId)).toBe(0);
    });
  });
});

describe('Confirm', () => {
  it('twice at once gives one run', async () => {
    const w = world();
    const regionId = 'run-confirm-twice';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      const [a, b] = await Promise.all([confirm(storage, w.deps, runId, actor), confirm(storage, w.deps, runId, actor)]);
      expect([a, b].map((x) => x.ok && x.run.runId)).toEqual([runId, runId]);
      expect((await runsOf(storage)).map((r) => 'status' in r && r.status)).toEqual(['running']);
      expect((await drive(storage, w, runId)).status).toBe('done');
      expect(w.cloud.duplicates).toEqual([]);
      expect(w.cloud.count('server', runId)).toBe(2);
    });
  });

  it('against the Confirm deadline firing gives one run before it, and none after it, in either order', async () => {
    for (const late of [false, true]) {
      for (const order of ['confirm-first', 'alarm-first'] as const) {
        const w = world();
        const regionId = `run-race-${late ? 'late' : 'early'}-${order === 'confirm-first' ? 'c' : 'a'}`;
        await inObject(regionId, async (storage) => {
          const { runId } = await submitted(storage, w, regionId);
          w.clock.t = START + CONFIRM_WITHIN_MS + (late ? 0 : -1);
          const calls = [() => confirm(storage, w.deps, runId, actor), () => alarm(storage, w.deps)];
          await Promise.all((order === 'confirm-first' ? calls : calls.reverse()).map((f) => f()));
          const run = await runOf(storage, runId);
          expect([regionId, run.status]).toEqual([regionId, late ? 'cancelled' : 'running']);
          expect((await sealedLeft(storage, runId)).token).toBe(!late);
        });
      }
    }
  });
});

describe('a run that stops keeps no token and no secret, and its undo removes the keys', () => {
  it('a cancelled plan, a run cancelled after its keys were made, and a run past its deadline', async () => {
    const w = world();
    // A plan cancelled before Confirm.
    await inObject('run-stop-plan', async (storage) => {
      const { runId } = await submitted(storage, w, 'run-stop-plan');
      expect(await cancel(storage, w.deps, runId, actor)).toMatchObject({ ok: true, run: { status: 'cancelled' } });
      expect(await sealedLeft(storage, runId)).toEqual({ token: false, secrets: 0 });
    });
    // Cancelled once both keys exist and the bundle step is done, before the register step.
    await inObject('run-stop-cancel', async (storage) => {
      const { runId } = await submitted(storage, w, 'run-stop-cancel');
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'bundle')?.status === 'done');
      expect(await sealedLeft(storage, runId)).toEqual({ token: true, secrets: 2 });
      const stopped = await cancel(storage, w.deps, runId, actor);
      expect(stopped).toMatchObject({ ok: true, run: { status: 'stopped', reason: expect.stringMatching(/^stopped at network: cancelled by .*; costs 5 EUR a month until undone$/) } });
      expect(await sealedLeft(storage, runId)).toEqual({ token: false, secrets: 0 });
      expect(w.cloud.count('access-key', runId)).toBe(2);
      // A person added a user of their own to the run's storage: the undo leaves it, and says so.
      w.cloud.plant({ kind: 'user', id: 'a-person', name: 'a-person', labels: {}, parent: (await stepIds(storage, runId)).storage! });
      const undone = w.kept(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor }));
      expect(undone).toMatchObject({
        ok: true, outcome: { kept: 2, failed: [], token: 'revoked', left: [{ kind: 'user', id: 'a-person', reason: expect.stringMatching(/did not name/) }] }, run: { status: 'undone' },
      });
      expect(w.cloud.resources.some((r) => r.id === 'a-person')).toBe(true);
      expect(w.cloud.count('access-key', runId)).toBe(0);
      expect(w.cloud.count('bucket', runId)).toBe(1);
    });
    // Past the deadline: the token's expiry, here 40 minutes after the submit.
    await inObject('run-stop-deadline', async (storage) => {
      const { runId, deadline } = await submitted(storage, w, 'run-stop-deadline', new Date(START + 40 * 60_000).toISOString());
      expect(deadline).toBe(new Date(START + 40 * 60_000).toISOString());
      await confirm(storage, w.deps, runId, actor);
      w.cloud.failAlways.add('list:storage'); // the provider never answers the step: it waits, and the deadline stops it
      const run = await drive(storage, w, runId);
      expect(run).toMatchObject({ status: 'stopped', reason: expect.stringMatching(/^stopped at storage: the deadline passed/) });
      expect(await sealedLeft(storage, runId)).toEqual({ token: false, secrets: 0 });
      w.cloud.failAlways.delete('list:storage');
      expect(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN_2, tokenExpiresAt: soon(w), actor, deleteBucket: true })).toMatchObject({ ok: true, outcome: { removed: 0, kept: 0 }, run: { status: 'undone' } });
    });
  });

  it(`stops after ${UNCERTAIN_CAP} failed creates of one step and asks a person; a record of another version stops too`, async () => {
    const w = world();
    await inObject('run-stop-cap', async (storage) => {
      const { runId } = await submitted(storage, w, 'run-stop-cap');
      await confirm(storage, w.deps, runId, actor);
      w.cloud.failAlways.add(`create:${resourceName(runId, 'storage')}`);
      expect(await drive(storage, w, runId)).toMatchObject({ status: 'stopped', reason: expect.stringMatching(/a person looks/) });
      expect(await sealedLeft(storage, runId)).toEqual({ token: false, secrets: 0 });
      // Its undo answers in words, never 502: it waits out the settle time, then asks to go on without the step.
      w.clock.t += 120_000;
      expect(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true }))
        .toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/storage may have made something no list shows/) });
      expect(w.kept(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true, acceptUnaccounted: true })))
        .toMatchObject({ ok: true, outcome: { unaccounted: ['storage'] } });
    });
    await inObject('run-stop-cap-server', async (storage) => {
      const { runId } = await submitted(storage, w, 'run-stop-cap-server');
      await confirm(storage, w.deps, runId, actor);
      w.cloud.failAlways.add(`create:${resourceName(runId, 'server-1')}`);
      // The server whose creates were not seen to succeed may still have been made: its cost is counted, and the reason says so.
      const stopped = await drive(storage, w, runId);
      expect(stopped).toMatchObject({ status: 'stopped', reason: expect.stringMatching(/costs up to [0-9.]+ EUR a month until undone/) });
      expect(stopped.reason).toMatch(/server-1/);
      const server = stopped.plan.lines.filter((l) => l.step === 'server-1').reduce((sum, l) => sum + Number(l.monthly), 0);
      const without = stopped.plan.lines.filter((l) => ['storage', 'network'].includes(l.step)).reduce((sum, l) => sum + Number(l.monthly), 0);
      expect(Number(/up to ([0-9.]+) EUR/.exec(stopped.reason!)![1])).toBeGreaterThanOrEqual(server + without);
    });
    await inObject('run-stop-version', async (storage) => {
      const { runId } = await submitted(storage, w, 'run-stop-version');
      await confirm(storage, w.deps, runId, actor);
      const stored = (await storage.get<StoredRun>(`run:${runId}`))!;
      // A later version whose run record this worker cannot read either: stop() throws, so the fallback write stores the stop.
      await storage.put(`run:${runId}`, { ...stored, version: RUN_RECORD_VERSION + 1, record: { laterShape: true } });
      await alarm(storage, w.deps);
      expect(await storage.get<StoredRun>(`run:${runId}`)).toMatchObject({ status: 'stopped', reason: expect.stringMatching(/does not read: undo it/) });
      expect(await sealedLeft(storage, runId)).toEqual({ token: false, secrets: 0 });
      // Listed, never hidden, with nothing to press; and what it costs cannot be priced into a new plan.
      expect(await runsOf(storage)).toEqual([{ runId, regionId: 'run-stop-version', version: RUN_RECORD_VERSION + 1, madeBy: 'newer-version' }]);
      expect(await submit(storage, w.deps, { form: formFor('run-stop-version'), token: TOKEN, tokenExpiresAt: new Date(w.clock.t + 2 * 3600_000).toISOString(), actor }))
        .toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/made by another version of this worker/) });
    });
  });
});

it('keeps the token and every key secret out of storage, logs, console, answers and the registry, also when the provider echoes the token; the nodes\' key and the cluster key are held only sealed', async () => {
  const w = world({ echoToken: true });
  const snapshots: unknown[] = [];
  let keptStorageOf = '';
  await inObject('run-secrets', async (storage) => {
    const { runId } = await submitted(storage, w, 'run-secrets');
    await confirm(storage, w.deps, runId, actor);
    w.cloud.failOnce.add(`create:${resourceName(runId, 'network')}`);
    w.cloud.loseAnswer.add(resourceName(runId, 'key-nodes'));
    w.cloud.failOnce.add('list:server');
    for (let i = 0; i < 200 && (await runOf(storage, runId)).status === 'running'; i++) {
      await alarm(storage, w.deps);
      snapshots.push(await entries(storage));
      w.clock.t += 30_000;
    }
    expect((await runOf(storage, runId)).status).toBe('done');
    w.kept(await runsOf(storage));
  });
  // A second run, stopped with its keys made, then undone with another token.
  await inObject('run-secrets-undo', async (storage) => {
    const { runId } = await submitted(storage, w, 'run-secrets-undo', undefined, TOKEN_2);
    keptStorageOf = runId;
    await confirm(storage, w.deps, runId, actor);
    await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'key-deploy')?.status === 'done');
    snapshots.push(await entries(storage));
    w.kept(await cancel(storage, w.deps, runId, actor));
    w.cloud.failOnce.add(`remove:${(await stepIds(storage, runId))['user-nodes']}`);
    const partly = w.kept(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor })); // the provider refuses one, echoing the token
    expect(partly).toMatchObject({ ok: true, outcome: { failed: [{ kind: 'user', error: 'the provider answered failed' }], token: 'not-revoked' }, run: { status: 'stopped' } });
    expect(w.kept(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor }))).toMatchObject({ ok: true, run: { status: 'undone' } });
    snapshots.push(await entries(storage));
  });
  // The routes: what an issue says about a token typed in the wrong shape.
  const routes = regionRunRoutes({ enabled: true, staff: async () => actor, runs: () => ns().get(ns().idFromName('run-secrets-route')), regions: async () => [] });
  const refused = await routes.request('/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ form: formFor('run-secrets-route'), token: `${TOKEN} two`, tokenExpiresAt: 'soon' }) });
  w.answers.push(await refused.text());
  // The sealed record holds the nodes' key and the cluster key: its one reader opens them, so the search below
  // looks for values that are really stored.
  const forNodes = await regionNodeCredentials(env.AUTH_DB, bindings, 'run-secrets');
  if (!forNodes.ok) throw new Error(`no node credentials: ${forNodes.missing.join(', ')}`);
  expect(w.secrets).toContain(forNodes.nodeSecret);
  // What staff read of the registry, and what the deploy reader hands out.
  const registry = fleetRegionRoutes({ db: env.AUTH_DB, bindings, staff: async () => actor, scope: async () => undefined, releaseOf: async () => undefined, manifestOf: async () => null, activeScopes: async () => [], recordPause: async () => {} });
  const listed = await registry.request('/');
  expect(listed.status).toBe(200);
  w.answers.push(await listed.text());
  // The deploy reader hands out the deploy key, its job, and nothing of the nodes'.
  const forDeploy = (await regionCredential(env.AUTH_DB, bindings, 'run-secrets', 'bucket', 'UNUSED'))!;
  for (const value of [forNodes.nodeSecret, forNodes.clusterKey, forNodes.nodeKeyId]) expect(forDeploy.includes(value)).toBe(false);

  const tables = (await env.AUTH_DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all<{ name: string }>()).results.map((t) => t.name);
  expect(tables).toEqual(expect.arrayContaining(['fleet_regions', 'fleet_region_nodes', 'fleet_region_credentials']));
  const rows = await Promise.all(tables.map((t) => env.AUTH_DB.prepare(`SELECT * FROM "${t}"`).all()));
  const everything = JSON.stringify({ snapshots, logs: w.logs, written, answers: w.answers, rows: rows.map((r) => r.results) });
  // The provider does repeat a token, in its labels and its error text: a raw call shows it.
  expect(JSON.stringify(await w.cloud.as('probe-token-0123').labelled('storage', keptStorageOf))).toContain('probe-token-0123');
  expect(w.secrets.length).toBeGreaterThanOrEqual(4);
  for (const secret of [TOKEN, UNDO_TOKEN, TOKEN_2, UNDO_TOKEN_2, ...w.secrets, forNodes.clusterKey]) expect(everything.includes(secret), `${secret.slice(0, 12)}… was written`).toBe(false);
});

describe('the stored run, under the run\'s guarantees', () => {
  it('stores each step as creating before its create, and a run cut off there wakes to wait, never to make a second one', async () => {
    const w = world();
    const regionId = 'run-write-ahead';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      const atCreate: string[] = [];
      let cutOff: StoredRun | undefined;
      w.hooks.beforeCreate = async (spec) => {
        const stored = (await storage.get<StoredRun>(`run:${runId}`))!;
        atCreate.push(stored.record.steps.find((s) => s.status === 'creating')?.key ?? 'none');
        if (spec.name === resourceName(runId, 'network') && !cutOff) cutOff = structuredClone(stored);
      };
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'network')?.status === 'done');
      expect(atCreate.length).toBeGreaterThanOrEqual(7);
      expect(atCreate).not.toContain('none');
      // The object ended at the network's create: what it had stored then is what the next alarm reads.
      w.hooks.beforeCreate = undefined;
      w.cloud.listLag = 2;
      await storage.put(`run:${runId}`, cutOff!);
      expect(cutOff!.record.steps.find((s) => s.key === 'network')).toMatchObject({ status: 'creating' });
      expect((await drive(storage, w, runId)).status).toBe('done');
      expect(w.cloud.duplicates).toEqual([]);
      expect(w.cloud.count('network', runId)).toBe(1);
    });
  });

  it('stops every run at its check step while the node-start steps are not built, as the worker passes none: nothing made, token wiped', async () => {
    const w = world();
    const { nodeStart: _, ...bare } = w.deps;
    const regionId = 'run-nodes-not-built';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, { ...w, deps: bare }, regionId);
      await confirm(storage, bare, runId, actor);
      const ended = await drive(storage, { ...w, deps: bare }, runId);
      expect(ended).toMatchObject({ status: 'stopped', reason: expect.stringContaining(`stopped at check: ${NODES_NOT_BUILT}`) });
      expect(w.cloud.resources).toEqual([]);
      expect(await sealedLeft(storage, runId)).toEqual({ token: false, secrets: 0 });
    });
  });

  it('makes nothing after a stop that lands while a step waits on the provider', async () => {
    const w = world();
    const regionId = 'run-stop-in-flight';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'bundle')?.status === 'done');
      w.hooks.beforeList = async () => {
        w.hooks.beforeList = undefined;
        await cancel(storage, w.deps, runId, actor); // answered while the network step looks for its network
      };
      await alarm(storage, w.deps);
      expect(await runOf(storage, runId)).toMatchObject({ status: 'stopped' });
      expect(w.cloud.count('network', runId)).toBe(0);
      expect(w.logs).toContainEqual(expect.objectContaining({ runId, step: 'refused-write' }));
      expect((await storage.get<StoredRun>(`run:${runId}`))!.record).toMatchObject({ stopped: expect.stringMatching(/cancelled by/) });
    });
  });

  it('stops a running run before its undo, waits out a step whose create was not seen to succeed, and finds it on a later undo', async () => {
    const w = world();
    const regionId = 'run-undo-running';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'network')?.status === 'done');
      w.cloud.listLag = 14;
      w.cloud.loseAnswer.add(resourceName(runId, 'server-1'));
      await alarm(storage, w.deps); // server-1 made, its answer lost: uncertain
      const early = await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true });
      expect(early).toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/may still show what it made/) });
      expect(await runOf(storage, runId)).toMatchObject({ status: 'stopped' });
      await alarm(storage, w.deps);
      expect(w.cloud.count('server', runId)).toBe(1); // the stop held: nothing more was made
      // A new plan for the region counts the server no list shows yet at its planned cost beside the storage.
      const next = await submit(storage, w.deps, { form: formFor(regionId, '200'), token: TOKEN, tokenExpiresAt: new Date(w.clock.t + 2 * 3600_000).toISOString(), actor });
      expect(next.ok && next.run.plan.earlierMonthly).toBe('31.208');
      if (next.ok) await cancel(storage, w.deps, next.run.runId, actor);
      w.clock.t += 120_000;
      expect(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true })).toMatchObject({ ok: false, detail: expect.stringMatching(/confirm the undo without them/) });
      const accepted = await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true, acceptUnaccounted: true });
      expect(accepted).toMatchObject({ ok: true, outcome: { unaccounted: ['server-1'], token: 'not-revoked', tokenExpiresAt: soon(w) }, run: { status: 'stopped' } });
      expect(w.cloud.revoked.has(UNDO_TOKEN)).toBe(false);
      // The list catches up: the next undo finds the server, the run keeps it as accounted, and is undone.
      const later = await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true, acceptUnaccounted: true });
      expect(later).toMatchObject({ ok: true, outcome: { accounted: ['server-1'], unaccounted: [], failed: [], remaining: 0, token: 'revoked' }, run: { status: 'undone' } });
      expect((await storage.get<StoredRun>(`run:${runId}`))!.record.steps.find((s) => s.key === 'server-1')).toMatchObject({ accounted: true });
      expect(w.cloud.count('server', runId) + w.cloud.count('disk', runId)).toBe(0);
    });
  });
});

describe('removing a registered region', () => {
  /** A region registered by a finished run. */
  const registered = async (storage: Storage, w: World, regionId: string) => {
    const { runId } = await submitted(storage, w, regionId);
    await confirm(storage, w.deps, runId, actor);
    expect((await drive(storage, w, runId)).status).toBe('done');
    return runId;
  };
  const rowsOf = async (regionId: string) => {
    const [regions, nodes, credentials] = await Promise.all(['fleet_regions WHERE id', 'fleet_region_nodes WHERE region_id', 'fleet_region_credentials WHERE region_id']
      .map((t) => env.AUTH_DB.prepare(`SELECT COUNT(*) AS n FROM ${t} = ?`).bind(regionId).first<{ n: number }>()));
    return { regions: regions!.n, nodes: nodes!.n, credentials: credentials!.n };
  };

  it('is refused while a tenant or an app is placed on it, naming them; then goes halfway, waits for a person, and finishes on the next call', async () => {
    const w = world();
    const regionId = 'run-remove';
    await inObject(regionId, async (storage) => {
      const runId = await registered(storage, w, regionId);
      expect(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor })).toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/remove the region instead/) });
      // The person types the region's id to confirm: another name touches nothing.
      expect(await removeRegion(storage, w.deps, runId, { confirmRegion: 'run-remove-2', token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true }))
        .toMatchObject({ ok: false, status: 409, detail: `type the region's id, ${regionId}, to confirm its removal` });
      expect(await rowsOf(regionId)).toEqual({ regions: 1, nodes: 2, credentials: 1 });
      await env.AUTH_DB.batch([
        env.AUTH_DB.prepare("INSERT INTO fleet_tenant_regions (tenant_id, region_id, added_by) VALUES ('tenant-a', ?, 'staff')").bind(regionId),
        env.AUTH_DB.prepare("INSERT INTO fleet_app_placements (tenant_id, vertical_slug, added_by) VALUES ('tenant-a', 'todo', 'staff')"),
      ]);
      const total = w.cloud.resources.length;
      const placed = await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true });
      expect(placed).toMatchObject({ ok: false, status: 409, detail: `region ${regionId} has tenants tenant-a; apps tenant-a/todo placed on it: move them off first` });
      expect(await rowsOf(regionId)).toEqual({ regions: 1, nodes: 2, credentials: 1 });
      expect(w.cloud.resources).toHaveLength(total);
      await env.AUTH_DB.batch([
        env.AUTH_DB.prepare("DELETE FROM fleet_app_placements WHERE tenant_id = 'tenant-a'"),
        env.AUTH_DB.prepare("DELETE FROM fleet_tenant_regions WHERE tenant_id = 'tenant-a'"),
      ]);
      // The row a publication pass leaves for a region that has answered.
      await env.AUTH_DB.prepare("INSERT INTO fleet_region_status (region_id, accepted_pass_at) VALUES (?, '2026-01-01T00:00:00.000Z')").bind(regionId).run();
      // Something carrying the run's label under a name it never gave, and a removal that fails once.
      w.cloud.plant({ kind: 'server', id: 'their-db', name: 'their-db', labels: { 'substrat-run': runId } });
      w.cloud.failOnce.add(`remove:${(await stepIds(storage, runId))['server-1']}`);
      const halfway = await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true });
      expect(halfway).toMatchObject({
        ok: true, run: { status: 'removing' },
        outcome: { failed: [{ kind: 'server' }], remaining: 3, token: 'not-revoked', tokenExpiresAt: soon(w), left: [{ id: 'their-db' }] },
      });
      expect(await rowsOf(regionId)).toEqual({ regions: 0, nodes: 0, credentials: 0 });
      expect(await env.AUTH_DB.prepare('SELECT region_id FROM fleet_region_status WHERE region_id = ?').bind(regionId).first()).toBeNull();
      // No timer goes on with it: an alarm an hour later reaches no provider.
      const before = JSON.stringify(w.cloud.resources);
      w.clock.t += 3600_000;
      await alarm(storage, w.deps);
      expect(JSON.stringify(w.cloud.resources)).toBe(before);
      expect((await runOf(storage, runId)).status).toBe('removing');
      const finished = await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN_2, tokenExpiresAt: soon(w), actor, deleteBucket: true });
      expect(finished).toMatchObject({ ok: true, run: { status: 'undone', reason: `region removed by ${actor}` }, outcome: { failed: [], remaining: 0, token: 'revoked' } });
      expect(w.cloud.resources.map((r) => r.id)).toEqual(['their-db']); // everything the run made is gone; what it did not make stays
    });
  });

  it('a region that answered a publication pass is removed and undone: no row and no machine is left', async () => {
    const w = world();
    const regionId = 'run-remove-published';
    await inObject(regionId, async (storage) => {
      const runId = await registered(storage, w, regionId);
      // The scheduled pass itself writes the status row, for a region that accepts its directory. No app is placed, so it reads no directory entry.
      await publishRegionDirectories(env.AUTH_DB, {} as never, actor, bindings, (async () => new Response(null, { status: 204 })) as typeof fetch);
      expect(await env.AUTH_DB.prepare('SELECT 1 AS held FROM fleet_region_status WHERE region_id = ? AND accepted_pass_at IS NOT NULL').bind(regionId).first()).toEqual({ held: 1 });
      expect(await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true }))
        .toMatchObject({ ok: true, run: { status: 'undone' }, outcome: { failed: [], remaining: 0, token: 'revoked' } });
      expect(await rowsOf(regionId)).toEqual({ regions: 0, nodes: 0, credentials: 0 });
      expect(await env.AUTH_DB.prepare('SELECT region_id FROM fleet_region_status WHERE region_id = ?').bind(regionId).first()).toBeNull();
      expect(w.cloud.resources).toEqual([]);
    });
  });

  it('makes every check that can refuse before the run is stopped or a row goes: a token stated to live 3 days, or one that sees none of the run\'s items, leaves everything as it was', async () => {
    const w = world();
    const regionId = 'run-remove-checks-first';
    await inObject(regionId, async (storage) => {
      const runId = await registered(storage, w, regionId);
      const total = w.cloud.resources.length;
      const long = new Date(w.clock.t + 3 * 24 * 3600_000).toISOString();
      expect(await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN, tokenExpiresAt: long, actor, deleteBucket: true }))
        .toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/state when the token expires/) });
      w.cloud.accountOf.set(UNDO_TOKEN, 'account-2');
      w.cloud.blind.add(UNDO_TOKEN);
      expect(await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true }))
        .toMatchObject({ ok: false, status: 409, detail: ACCOUNT_SEES_NONE });
      expect(await rowsOf(regionId)).toEqual({ regions: 1, nodes: 2, credentials: 1 });
      expect((await runOf(storage, runId)).status).toBe('done');
      expect(w.cloud.resources).toHaveLength(total);
      w.cloud.blind.delete(UNDO_TOKEN);
      w.cloud.accountOf.delete(UNDO_TOKEN);
      expect(await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true }))
        .toMatchObject({ ok: true, run: { status: 'undone' } });
    });
  });

  it('a run already removing still reserves its cost for a new plan, and goes on past a row another region took under the id since, leaving that row', async () => {
    const w = world();
    const regionId = 'run-remove-taken';
    await inObject(regionId, async (storage) => {
      const runId = await registered(storage, w, regionId);
      w.cloud.failOnce.add(`remove:${(await stepIds(storage, runId))['server-1']}`);
      const halfway = await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true });
      expect(halfway).toMatchObject({ ok: true, run: { status: 'removing' } });
      expect(await rowsOf(regionId)).toEqual({ regions: 0, nodes: 0, credentials: 0 });
      // What the removing run still holds counts against a new plan's ceiling.
      const next = await submit(storage, w.deps, { form: formFor(regionId, '200'), token: 'cloud-token-plan-3c9d1e7f52', tokenExpiresAt: new Date(w.clock.t + 2 * 3600_000).toISOString(), actor });
      expect(next).toMatchObject({ ok: true });
      expect(next.ok && Number(next.run.plan.earlierMonthly)).toBeGreaterThan(0);
      if (next.ok) await cancel(storage, w.deps, next.run.runId, actor);
      // The id is taken by another region since: its row is not this run's, so it is left, and the removal goes on.
      await registeredFirst(regionId, 'another-regions-bucket', deployKeyOf(`${regionId}-other`), {});
      try {
        const finished = await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN_2, tokenExpiresAt: soon(w), actor, deleteBucket: true });
        expect(finished).toMatchObject({ ok: true, run: { status: 'undone' }, outcome: { failed: [], remaining: 0 } });
        expect(w.cloud.count('server', runId)).toBe(0);
        expect(await env.AUTH_DB.prepare('SELECT bucket FROM fleet_regions WHERE id = ?').bind(regionId).first()).toEqual({ bucket: 'another-regions-bucket' });
      } finally {
        await env.AUTH_DB.batch(['fleet_region_credentials', 'fleet_region_nodes'].map((t) => env.AUTH_DB.prepare(`DELETE FROM ${t} WHERE region_id = ?`).bind(regionId))
          .concat(env.AUTH_DB.prepare('DELETE FROM fleet_regions WHERE id = ?').bind(regionId)));
      }
    });
  });

  it('keeps every row when a placement lands between the check and the batch, and says nothing was removed', async () => {
    const w = world();
    const regionId = 'run-remove-placed-late';
    await inObject(regionId, async (storage) => {
      const runId = await registered(storage, w, regionId);
      const db = env.AUTH_DB;
      let landed = false;
      const racing = {
        prepare: (sql: string) => db.prepare(sql),
        batch: async (statements: D1PreparedStatement[]) => {
          if (!landed && statements.length === 4) { // the batch of DELETEs, not placedOn's two reads
            landed = true;
            await db.prepare("INSERT INTO fleet_tenant_regions (tenant_id, region_id, added_by) VALUES ('tenant-late', ?, 'staff')").bind(regionId).run();
          }
          return db.batch(statements);
        },
      } as unknown as D1Database;
      try {
        const total = w.cloud.resources.length;
        expect(await removeRegion(storage, { ...w.deps, db: racing }, runId, { confirmRegion: regionId, token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true }))
          .toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/has tenants tenant-late placed on it: nothing was removed/) });
        expect(landed).toBe(true);
        expect(await rowsOf(regionId)).toEqual({ regions: 1, nodes: 2, credentials: 1 });
        expect(w.cloud.resources).toHaveLength(total);
      } finally {
        await db.prepare("DELETE FROM fleet_tenant_regions WHERE tenant_id = 'tenant-late'").run();
      }
    });
  });

  it('leaves a registry row that names another bucket: it is not the run\'s', async () => {
    const w = world();
    const regionId = 'run-remove-foreign';
    await inObject(regionId, async (storage) => {
      const runId = await registered(storage, w, regionId);
      const { bucket } = (await env.AUTH_DB.prepare('SELECT bucket FROM fleet_regions WHERE id = ?').bind(regionId).first<{ bucket: string }>())!;
      await env.AUTH_DB.prepare("UPDATE fleet_regions SET bucket = 'someone-elses' WHERE id = ?").bind(regionId).run();
      try {
        const total = w.cloud.resources.length;
        expect(await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true }))
          .toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/another region .*not this run's, and is left/) });
        expect(await rowsOf(regionId)).toEqual({ regions: 1, nodes: 2, credentials: 1 });
        expect(w.cloud.resources).toHaveLength(total);
        expect((await runOf(storage, runId)).status).toBe('done');
      } finally {
        // The sealed record is bound to the row: left changed, it stays unreadable, and every later
        // registration in this file is refused for it (unknown is not "no duplicate").
        await env.AUTH_DB.prepare('UPDATE fleet_regions SET bucket = ? WHERE id = ?').bind(bucket, regionId).run();
      }
    });
  });

  it('a register that refuses after the registry holds its rows: undo asks the registry and refuses; removal takes the rows out, then the machines', async () => {
    const w = world();
    const regionId = 'run-register-refused-held';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.status !== 'done')?.key === 'register');
      // Rows under the run's bucket that do not read back with its nodes' key: the step refuses with them written.
      await registeredFirst(regionId, resourceName(runId, 'bucket'), deployKeyOf(regionId), {});
      const ended = await drive(storage, w, runId);
      expect(ended.steps.find((s) => s.key === 'register')).toMatchObject({ status: 'refused' });
      expect(await rowsOf(regionId)).toMatchObject({ regions: 1 });
      const refused = w.kept(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true }));
      expect(refused).toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/registry holds region run-register-refused-held as run .* registered it/) });
      expect(w.cloud.count('server', runId)).toBe(2);
      const removed = w.kept(await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN_2, tokenExpiresAt: soon(w), actor, deleteBucket: true }));
      expect(removed).toMatchObject({ ok: true, outcome: { failed: [], remaining: 0 }, run: { status: 'undone' } });
      expect(await rowsOf(regionId)).toEqual({ regions: 0, nodes: 0, credentials: 0 });
      expect(w.cloud.count('server', runId)).toBe(0);
    });
  });

  it('removes a region whose run registered it without finishing: the revoke step keeps failing, so the run is stopped, then the registry, then the machines (D)', async () => {
    const w = world();
    const regionId = 'run-remove-unfinished';
    await inObject(regionId, async (storage) => {
      w.cloud.failAlways.add('revoke');
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => (r.steps.find((s) => s.key === 'revoke')?.attempts ?? 0) >= 2);
      expect(await runOf(storage, runId)).toMatchObject({ status: 'running' });
      expect(await rowsOf(regionId)).toEqual({ regions: 1, nodes: 2, credentials: 1 });
      w.cloud.failAlways.delete('revoke');
      const removed = await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true });
      expect(removed).toMatchObject({ ok: true, outcome: { failed: [], remaining: 0, token: 'revoked' }, run: { status: 'undone' } });
      expect(await rowsOf(regionId)).toEqual({ regions: 0, nodes: 0, credentials: 0 });
      expect(w.cloud.count('server', runId)).toBe(0);
    });
  });
});

/** Hold a call at a hook until released: what another call does meanwhile is what the object admits. */
const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, wait: () => opened };
};

describe('calls the object admits while another awaits (B1, B2, the undo marker, versions)', () => {
  it('two submits at once give one plan: the second is checked again after its last await that is not storage; confirm refuses a plan that is not current', async () => {
    const w = world();
    const regionId = 'run-two-submits';
    await inObject(regionId, async (storage) => {
      const held = gate();
      w.hooks.beforePrices = async () => {
        w.hooks.beforePrices = undefined; // only the first submit waits
        await held.wait();
      };
      const first = submit(storage, w.deps, { form: formFor(regionId), token: TOKEN, tokenExpiresAt: new Date(START + 2 * 3600_000).toISOString(), actor });
      const second = await submitted(storage, w, regionId, undefined, TOKEN_2);
      held.open();
      expect(await first).toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/submitted meanwhile: one run at a time/) });
      const runs = await runsOf(storage);
      expect(runs.map((r) => r.runId)).toEqual([second.runId]);
      expect(Object.keys(await entries(storage)).filter((k) => k.startsWith('token:'))).toEqual([`token:${second.runId}`]);
      // A planned run the object does not step (as two submits could once leave): confirm refuses it.
      const stray = { ...(await storage.get<StoredRun>(`run:${second.runId}`))!, runId: 'stray' };
      await storage.put('run:stray', stray);
      expect(await confirm(storage, w.deps, 'stray', actor)).toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/not the region's current run/) });
    });
  });

  it('reads an undo stored before it said what is left, and one written by a newer worker with fields this one does not know, without losing either', async () => {
    const w = world();
    await inObject('run-undo-words', async (storage) => {
      const { runId } = await submitted(storage, w, 'run-undo-words');
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'network')?.status === 'done');
      await cancel(storage, w.deps, runId, actor);
      const undone = w.kept(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor }));
      expect(undone).toMatchObject({ ok: true, outcome: { leftInWords: expect.stringMatching(/^Left: storage .*, 5 EUR a month excl\. tax until removed\.$/), leftMonthly: '5', currency: 'EUR' } });
      const stored = (await storage.get<StoredRun>(`run:${runId}`))!;
      const { leftInWords: _w, leftMonthly: _m, currency: _c, ...older } = stored.lastUndo!;
      // A row from before: the view reads it, and says nothing it does not hold.
      expect(viewOf({ ...stored, lastUndo: older }).lastUndo).toEqual(older);
      // A row from a newer worker: what this reader does not know passes through, as leftInWords passes an older one.
      const newer = { ...stored.lastUndo!, saidLater: 'x' } as StoredRun['lastUndo'];
      expect(viewOf({ ...stored, lastUndo: newer }).lastUndo).toEqual(newer);
    });
  });

  it('refuses a second undo while one is in progress, and takes the next once it answered', async () => {
    const w = world();
    const regionId = 'run-two-undos';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'network')?.status === 'done');
      await cancel(storage, w.deps, runId, actor);
      const held = gate();
      w.hooks.beforeList = async () => {
        w.hooks.beforeList = undefined;
        await held.wait();
      };
      const first = undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN_2, tokenExpiresAt: soon(w), actor }))
        .toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(/undo of run .* is in progress/) });
      held.open();
      expect(await first).toMatchObject({ ok: true });
      expect(Object.keys(await entries(storage)).some((k) => k.startsWith('undoing:'))).toBe(false);
    });

    // An undo that outlives its hold: a second one takes the run, and the first one's end leaves the second's hold.
    await inObject('run-undo-outlived', async (storage) => {
      const { runId } = await submitted(storage, w, 'run-undo-outlived');
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'network')?.status === 'done');
      await cancel(storage, w.deps, runId, actor);
      const another = { since: new Date(w.clock.t + UNDO_HOLD_MS + 1).toISOString(), holder: 'another-undo' };
      w.hooks.beforeList = async () => {
        w.hooks.beforeList = undefined;
        w.clock.t += UNDO_HOLD_MS + 1;
        await storage.put(`undoing:${runId}`, another);
      };
      // A token the first part did not revoke: the undo's first call reads its account.
      await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN_2, tokenExpiresAt: soon(w), actor });
      expect(await storage.get(`undoing:${runId}`)).toEqual(another);
    });
  });

  it('confirm, cancel and undo refuse a record of another version', async () => {
    const w = world();
    const regionId = 'run-other-version';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await storage.put(`run:${runId}`, { ...(await storage.get<StoredRun>(`run:${runId}`))!, version: RUN_RECORD_VERSION + 1 });
      for (const answer of [
        await confirm(storage, w.deps, runId, actor),
        await cancel(storage, w.deps, runId, actor),
        await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor }),
      ]) expect(answer).toMatchObject({ ok: false, status: 409, detail: expect.stringMatching(new RegExp(`stored as version ${RUN_RECORD_VERSION + 1}, which this worker does not read`)) });
    });
  });

  it('a register that meets another region\'s row under its id refuses, and the run is stopped, not done', async () => {
    const w = world();
    const regionId = 'run-register-conflict';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.status !== 'done')?.key === 'register');
      await env.AUTH_DB.prepare(
        "INSERT INTO fleet_regions (id, provider, zone, bucket, bucket_region, endpoint, base_domain, bucket_key_ref, platform_secret_ref, added_by) VALUES (?, 'example', 'zone-1', 'someone-elses', 'zone-1', 'https://elsewhere.example.test', 'elsewhere.example.test', 'ref-a', 'ref-b', 'staff')",
      ).bind(regionId).run();
      const ended = await drive(storage, w, runId);
      expect(ended).toMatchObject({ status: 'stopped', reason: expect.stringMatching(/registry holds another region/) });
      expect(await sealedLeft(storage, runId)).toEqual({ token: false, secrets: 0 });
    });
  });

  it('revoking anyway ends a run whose token can only expire; its reservation goes, what turns up later still counts', async () => {
    const w = world();
    const regionId = 'run-expires';
    // A provider that cannot revoke a token: it answers that the token can only expire.
    const expiring: RegionRunsDeps = { ...w.deps, provider: (token) => ({ ...w.deps.provider(token), revokeToken: async () => 'expires' as const }) };
    await inObject(regionId, async (storage) => {
      /** What a new plan for the region counts for earlier runs; the plan is cancelled again. */
      const plan = async () => {
        const next = await submit(storage, expiring, { form: formFor(regionId, '200'), token: TOKEN, tokenExpiresAt: new Date(w.clock.t + 2 * 3600_000).toISOString(), actor });
        if (!next.ok) throw new Error(next.detail);
        await cancel(storage, expiring, next.run.runId, actor);
        return next.run.plan.earlierMonthly;
      };
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, expiring, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'network')?.status === 'done');
      w.cloud.failOnce.add(`create:${resourceName(runId, 'server-1')}`); // nothing made, but no list can prove it
      await alarm(storage, expiring);
      await cancel(storage, expiring, runId, actor);
      w.clock.t += 120_000;
      expect(await plan()).toBe('31.208'); // stopped: server-1 reserved beside the storage
      const ended = await undoRun(storage, expiring, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true, acceptUnaccounted: true, revokeAnyway: true });
      expect(ended).toMatchObject({
        ok: true, outcome: { unaccounted: ['server-1'], failed: [], remaining: 0, token: 'expires', tokenExpiresAt: soon(w) },
        run: { status: 'undone', reason: expect.stringMatching(/not revocable and expiring at/) },
      });
      expect(await plan()).toBe('0'); // undone: the reservation is released
      w.cloud.plant({ kind: 'server', id: 'late', name: resourceName(runId, 'server-1'), labels: { [RUN_LABEL]: runId }, plan: '2xCPU-4GB' });
      w.cloud.plant({ kind: 'disk', id: 'late-disk', name: diskName(resourceName(runId, 'server-1')), labels: { [RUN_LABEL]: runId }, parent: 'late', sizeGb: 50 });
      expect(await plan()).toBe('26.208'); // what the accepted step made turned up: listed, so counted
      w.cloud.plant({ kind: 'server', id: 'late-2', name: resourceName(runId, 'server-1'), labels: { [RUN_LABEL]: runId }, plan: '2xCPU-4GB' });
      w.cloud.plant({ kind: 'disk', id: 'late-disk-2', name: diskName(resourceName(runId, 'server-1')), labels: { [RUN_LABEL]: runId }, parent: 'late-2', sizeGb: 50 });
      expect(await plan()).toBe('52.416'); // a second copy under the same name: each listed copy counted, as for a stopped run
    });
  });

  it('an undo that revoked nothing while a step is unaccounted for leaves the run stopped; revoking anyway ends it', async () => {
    const w = world();
    const regionId = 'run-unaccounted';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'storage')?.status === 'done');
      w.cloud.listLag = 100; // the bucket is made, its answer lost, and no list shows it within these undos
      w.cloud.loseAnswer.add(resourceName(runId, 'bucket'));
      await alarm(storage, w.deps);
      await cancel(storage, w.deps, runId, actor);
      w.clock.t += 120_000;
      const kept = await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, acceptUnaccounted: true });
      expect(kept).toMatchObject({ ok: true, outcome: { unaccounted: ['bucket'], failed: [], remaining: 0, token: 'not-revoked' }, run: { status: 'stopped' } });
      const ended = await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, acceptUnaccounted: true, revokeAnyway: true });
      expect(ended).toMatchObject({ ok: true, run: { status: 'undone', reason: expect.stringMatching(/may have made something no list showed/) } });
    });
  });

  it('holds no token or key secret after every way a run ends, a crash included', async () => {
    const gone = async (storage: Storage, runId: string) => expect(await sealedLeft(storage, runId)).toEqual({ token: false, secrets: 0 });
    // Done.
    await inObject('end-done', async (storage) => {
      const w = world();
      const { runId } = await submitted(storage, w, 'end-done');
      await confirm(storage, w.deps, runId, actor);
      expect(await drive(storage, w, runId)).toMatchObject({ status: 'done' });
      await gone(storage, runId);
    });
    // Done, the revoke failing every time: registered, the token flagged not revoked, and staff told to revoke it by hand.
    await inObject('end-not-revoked', async (storage) => {
      const w = world();
      w.cloud.failAlways.add('revoke');
      const { runId } = await submitted(storage, w, 'end-not-revoked');
      await confirm(storage, w.deps, runId, actor);
      const ended = await drive(storage, w, runId);
      w.cloud.failAlways.delete('revoke');
      expect(ended).toMatchObject({ status: 'done', reason: expect.stringMatching(/could not be revoked: revoke it by hand at the provider/) });
      expect(ended.steps.find((s) => s.key === 'revoke')).toMatchObject({ status: 'done', attempts: REVOKE_ATTEMPTS });
      await gone(storage, runId);
    });
    // Cancelled as a plan, and not confirmed in time.
    await inObject('end-cancelled', async (storage) => {
      const w = world();
      const { runId } = await submitted(storage, w, 'end-cancelled');
      await cancel(storage, w.deps, runId, actor);
      await gone(storage, runId);
    });
    await inObject('end-unconfirmed', async (storage) => {
      const w = world();
      const { runId } = await submitted(storage, w, 'end-unconfirmed');
      w.clock.t += CONFIRM_WITHIN_MS;
      await alarm(storage, w.deps);
      expect(await runOf(storage, runId)).toMatchObject({ status: 'cancelled' });
      await gone(storage, runId);
    });
    // Stopped by a person, and at the deadline.
    await inObject('end-stopped', async (storage) => {
      const w = world();
      const { runId } = await submitted(storage, w, 'end-stopped');
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'key-nodes')?.status === 'done');
      await cancel(storage, w.deps, runId, actor);
      await gone(storage, runId);
    });
    await inObject('end-deadline', async (storage) => {
      const w = world();
      const { runId, deadline } = await submitted(storage, w, 'end-deadline');
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'key-nodes')?.status === 'done');
      w.clock.t = Date.parse(deadline);
      await alarm(storage, w.deps);
      expect(await runOf(storage, runId)).toMatchObject({ status: 'stopped' });
      await gone(storage, runId);
    });
    // A crash: the alarm cannot open the token (the ring binding gone). It stored its next wake-up first, then stops the run and wipes.
    await inObject('end-crash', async (storage) => {
      const w = world();
      const { runId, deadline } = await submitted(storage, w, 'end-crash');
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'key-nodes')?.status === 'done');
      const alarms = w.alarms.length;
      await alarm(storage, { ...w.deps, bindings: {} });
      expect(w.alarms[alarms]).toBe(Date.parse(deadline));
      expect(await runOf(storage, runId)).toMatchObject({ status: 'stopped', reason: expect.stringMatching(/could not go on/) });
      await gone(storage, runId);
    });
    // Undone.
    await inObject('end-undone', async (storage) => {
      const w = world();
      const { runId } = await submitted(storage, w, 'end-undone');
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'key-nodes')?.status === 'done');
      expect(await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true })).toMatchObject({ ok: true, run: { status: 'undone' } });
      await gone(storage, runId);
    });
  });
});

describe('the routes', () => {
  it('answer 404 while REGION_PROVISIONING is off, and 501 from a real object while no provider client is wired in', async () => {
    const runs = () => ns().get(ns().idFromName('run-route'));
    const body = JSON.stringify({ form: formFor('run-route'), token: TOKEN, tokenExpiresAt: new Date(Date.now() + 2 * 3600_000).toISOString() });
    const post = (enabled: boolean) => regionRunRoutes({ enabled, staff: async () => actor, runs, regions: async () => [] })
      .request('/', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    expect((await post(false)).status).toBe(404);
    const answered = await post(true);
    expect(answered.status).toBe(501);
    expect(await answered.text()).toMatch(/no provider client is wired in/);
    expect(await ns().get(ns().idFromName(INDEX)).regions()).toContain('run-route');
    expect(await runs().runs()).toEqual([]);
    // The later pass over kept things answers 404 off too, and reaches the object when on.
    const kept = (enabled: boolean) => regionRunRoutes({ enabled, staff: async () => actor, runs, regions: async () => [] })
      .request('/run-route/01JZRVN000000000000000000A/remove-kept', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: TOKEN, tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString() }) });
    expect((await kept(false)).status).toBe(404);
    const missing = await kept(true);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toMatch(/no run 01JZRVN000000000000000000A/);
  });
});

describe('a stop that lands while a secret is being made', () => {
  /** A stop as the object writes one: the run no longer running, its record stopped. */
  const stopStored = (kvOrStorage: { get<T>(k: string): T | undefined | Promise<T | undefined>; put(k: string, v: unknown): unknown }, runId: string, run: StoredRun) =>
    kvOrStorage.put(`run:${runId}`, { ...run, status: 'stopped', record: stopRun(run.record, 'stopped by the test') });
  const heldKeys = async (storage: Storage, runId: string) =>
    Object.entries(await entries(storage)).filter(([k, v]) => k.startsWith(`key:${runId}:`) && (v as { sealed?: string }).sealed).length;

  /** The key the provider made is held by id alone, still at the provider, and the run's undo removes it. */
  const keptForUndo = async (storage: Storage, w: ReturnType<typeof world>, runId: string, forgetId = false) => {
    const made = w.cloud.resources.filter((r) => r.kind === 'access-key');
    expect(made).toHaveLength(1);
    const held = Object.entries(await entries(storage)).filter(([k]) => k.startsWith(`key:${runId}:`));
    expect(held.map(([, v]) => v)).toEqual([{ keyId: made[0]!.id }]);
    if (forgetId) {
      // Undo does not need the stored id: the step stays creating with its create counted, and undo lists the keys
      // under the run's user by name and removes each before the user.
      expect((await storage.get<StoredRun>(`run:${runId}`))!.record.steps.find((s) => s.key === 'key-nodes')).toMatchObject({ status: 'creating', failedCreates: 1 });
      await storage.delete(held.map(([k]) => k));
    }
    await undoRun(storage, w.deps, runId, { token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true });
    expect(w.cloud.resources.filter((r) => r.kind === 'access-key')).toEqual([]);
  };

  it('during the access key create: the vault keeps the key\'s id and not its secret, and undo removes the key', async () => {
    const w = world();
    const regionId = 'run-stop-in-create';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      let stopped = false;
      w.hooks.beforeCreate = async (spec) => {
        if (spec.kind !== 'access-key' || stopped) return;
        stopped = true;
        await stopStored(storage, runId, (await storage.get<StoredRun>(`run:${runId}`))!);
      };
      await drive(storage, w, runId);
      expect(stopped).toBe(true);
      expect(await heldKeys(storage, runId)).toBe(0);
      await keptForUndo(storage, w, runId, true);
    });
  });

  it('between the seal and the write: the vault keeps the key\'s id and not its secret, and undo removes the key', async () => {
    const w = world();
    const regionId = 'run-stop-in-seal';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      let stopped = false;
      // The stop lands at the last moment there is: right before the guarded write's transaction reads the run.
      const stopping = new Proxy(storage, {
        get(target, prop) {
          if (prop === 'transactionSync') {
            return <T>(fn: () => T): T => {
              if (!stopped) stopped = true, stopStored(target.kv, runId, target.kv.get<StoredRun>(`run:${runId}`)!);
              return target.transactionSync(fn);
            };
          }
          const value = Reflect.get(target, prop) as unknown;
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      });
      await drive(stopping, w, runId);
      expect(stopped).toBe(true);
      expect(await heldKeys(storage, runId)).toBe(0);
      await keptForUndo(storage, w, runId);
    });
  });
});

describe('a removal reads the run again before it writes it', () => {
  const MEANWHILE = '2026-12-26T10:00:00.123Z';
  const bound = <T extends object>(o: T, key: PropertyKey) => { const v = Reflect.get(o, key) as unknown; return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(o) : v; };
  /** The registry, with `write` run once just before the first call `at` picks: a read of the placements, or the rows' delete batch. */
  const registryWith = (at: 'placements' | 'batch', write: () => Promise<void>) => {
    let done = false;
    const once = async () => { if (!done) done = true, await write(); };
    return new Proxy(env.AUTH_DB, {
      get: (t, p) => {
        // The delete batch, four statements; the placements read is a batch of two.
        if (p === 'batch' && at === 'batch') return async (...a: Parameters<D1Database['batch']>) => (a[0].length === 4 && (await once()), t.batch(...a));
        if (p !== 'prepare' || at !== 'placements') return bound(t, p);
        return (sql: string) => {
          const st = t.prepare(sql);
          if (!sql.includes('fleet_tenant_regions')) return st;
          return new Proxy(st, { get: (s, q) => q !== 'bind' ? bound(s, q) : (...a: unknown[]) => new Proxy(s.bind(...a), {
            get: (b, r) => r !== 'first' ? bound(b, r) : async (...x: []) => (await once(), b.first(...x)),
          }) });
        };
      },
    });
  };
  let fired = 0;
  const writeMeanwhile = (storage: Storage, runId: string) => async () => {
    fired++;
    const run = (await storage.get<StoredRun>(`run:${runId}`))!;
    await storage.put(`run:${runId}`, { ...run, confirmedAt: MEANWHILE });
  };

  it('a running run that registered: the stop keeps what was written while the checks waited', async () => {
    const w = world();
    const regionId = 'run-remove-reread-stop';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      await drive(storage, w, runId, (r) => r.steps.find((s) => s.key === 'register')?.status === 'done');
      w.deps = { ...w.deps, db: registryWith('placements', writeMeanwhile(storage, runId)) };
      fired = 0;
      await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true });
      expect(fired).toBe(1);
      expect((await storage.get<StoredRun>(`run:${runId}`))!.confirmedAt).toBe(MEANWHILE);
    });
  });

  it('a done run: the removing record keeps what was written while the registry rows went', async () => {
    const w = world();
    const regionId = 'run-remove-reread';
    await inObject(regionId, async (storage) => {
      const { runId } = await submitted(storage, w, regionId);
      await confirm(storage, w.deps, runId, actor);
      expect((await drive(storage, w, runId)).status).toBe('done');
      w.deps = { ...w.deps, db: registryWith('batch', writeMeanwhile(storage, runId)) };
      fired = 0;
      await removeRegion(storage, w.deps, runId, { confirmRegion: regionId, token: UNDO_TOKEN, tokenExpiresAt: soon(w), actor, deleteBucket: true });
      expect(fired).toBe(1);
      expect((await storage.get<StoredRun>(`run:${runId}`))!.confirmedAt).toBe(MEANWHILE);
    });
  });
});
