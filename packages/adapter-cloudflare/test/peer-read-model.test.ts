import { env, runInDurableObject, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { PeerCaller } from '@substrat-run/contracts';
import {
  createPeerCallResolver,
  peerOnReadEvidence,
  peerReadEvidence,
  renderPeerOnReadEvidence,
  renderPeerReadEvidence,
  type PeerCallDecision,
  type PeerCallTargetRowLike,
  type PeerReadModelComparison,
  type PeerReadModelOnRead,
} from '../src/route-resolver.js';
import { peerCallKvKey, readModelPeerCallReader, RouteMemoryCache, type PeerCallKey } from '../src/route-read-model.js';
import { computeRouteReadModelEntry, peerCallEntryKey, RouteReadModelPublisher, type RouteKvWriter } from '../src/route-read-model-publisher.js';
import { readPeerCallTarget } from '../src/peer-call-target.js';
import { warmDurableObject } from './do-warmup.js';

/**
 * #3395 follow-up: peer-call answers on the routing read model. The oracle is the directory's own
 * decision: whatever a change did, a published answer decides exactly what the directory decides,
 * and an answer the directory would refuse is not in KV at all (the router then asks the directory).
 */

interface Directory {
  peerCallTarget(t: string, s: string, cv: string, v: string, opts?: { publish?: boolean; explain?: boolean; scopeId?: string }): PeerCallTargetRowLike;
  settleRouteReadModel(): Promise<void>;
}

const AT = '2026-11-26T00:00:00.000Z';
const LATER = '2026-11-27T00:00:00.000Z';
const ns = () => env.ROUTES_CONTROL_PLANE;
const stub = () => ns().get(ns().idFromName('control-plane'));

/** The router's gates over a given answer: the decision a row makes, with no directory behind it. */
const decide = (caller: PeerCaller, target: string, row: PeerCallTargetRowLike): Promise<PeerCallDecision> =>
  createPeerCallResolver({ idFromName: () => 'id', get: () => ({ peerCallTarget: async () => row }) } as unknown as DurableObjectNamespace)(
    caller,
    target,
  );

interface World {
  tenant: string;
  caller: string;
  target: string;
  /** The caller's and the target's vertical slugs. */
  from: string;
  to: string;
  key: PeerCallKey;
  peer: PeerCaller;
}

/** A tenant, the caller's vertical and the target's (two versions, serving the first), one scope each. */
function seed(sql: SqlStorage, opts: { jurisdiction?: string | null; owners?: readonly [string | null, string | null]; teamSlug?: string } = {}): World {
  const id = ulid().toLowerCase();
  const prefix = opts.teamSlug === undefined ? '' : `${opts.teamSlug}/`;
  const from = `${prefix}from-${id}`;
  const to = `${prefix}to-${id}`;
  const w = { tenant: ulid(), caller: ulid(), target: ulid(), from, to };
  sql.exec(`INSERT INTO tenants (tenant_id, slug, name, created_at) VALUES (?, ?, 'T', ?)`, w.tenant, opts.teamSlug ?? `t-${id}`, AT);
  const version = (slug: string, n: string, host: string) =>
    sql.exec(
      `INSERT INTO vertical_versions (id, vertical_slug, version, manifest_digest, permission_digest, migration_digest,
         admission, created_at, deployment_ref, manifest_json)
       VALUES (?, ?, ?, 'm', 'p', 'g', 'admitted', ?, ?, ?)`,
      `${slug}-v${n}`, slug, `1.0.${n}`, AT, `${slug}-v${n}`, JSON.stringify({ outbound: [host], calls: [] }),
    );
  for (const [i, slug] of [from, to].entries()) {
    version(slug, '1', 'one.example');
    version(slug, '2', 'two.example');
    sql.exec(
      `INSERT INTO verticals (slug, name, source, owner_tenant, created_at, serving_ref, serving_version_id) VALUES (?, ?, 'cli', ?, ?, ?, ?)`,
      slug, slug, opts.owners?.[i] ?? null, AT, `${slug}-serving`, `${slug}-v1`,
    );
  }
  const scope = (scopeId: string, slug: string, jurisdiction: string | null) =>
    sql.exec(
      `INSERT INTO scopes (scope_id, tenant_id, slug, kind, name, vertical, vertical_version_id, serving_ref, jurisdiction, created_at)
       VALUES (?, ?, ?, 'install', 'S', ?, ?, ?, ?, ?)`,
      scopeId, w.tenant, `s-${scopeId.toLowerCase()}`, slug, `${slug}-v1`, `${slug}-serving`, jurisdiction, AT,
    );
  scope(w.caller, from, null);
  scope(w.target, to, opts.jurisdiction ?? null);
  return {
    ...w,
    key: { tenantId: w.tenant, callerScopeId: w.caller, callerVertical: from, vertical: to },
    peer: { vertical: from, tenantId: w.tenant, scopeId: w.caller, calls: [to], depth: 0 } as PeerCaller,
  };
}

/** What the read model decides with a cold memory, or `'miss'` when only the directory can answer. */
async function fromModel(w: World): Promise<PeerCallDecision | 'miss'> {
  const row = await readModelPeerCallReader({ kv: env.TEST_ROUTES, cache: new RouteMemoryCache() })(w.key);
  return row === 'miss' ? 'miss' : decide(w.peer, w.to, row);
}

describe('#3395 follow-up: peer-call answers on the routing read model', () => {
  beforeAll(async () => {
    await warmDurableObject(async () => (stub() as unknown as Directory).settleRouteReadModel());
  });

  it('every kind of change moves a published answer to what the directory decides, and a refusal out of KV', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const sql = state.storage.sql;
      const w = seed(sql);
      const ask = () => dir.peerCallTarget(w.tenant, w.caller, w.from, w.to, { publish: true });
      const second = ulid();
      const steps: Array<{ name: string; change: () => void; expect: (d: PeerCallDecision) => void }> = [
        {
          name: 'the router asked once: a serving target, its vertical’s policy',
          change: () => ask(),
          expect: (d) => expect(d).toMatchObject({ outcome: 'dispatch', scopeId: w.target, deploymentRef: `${w.to}-serving`, outboundHosts: ['one.example'] }),
        },
        {
          name: 'promote: the serving policy moves, and no peer entry is rewritten for it',
          change: () => sql.exec(`UPDATE verticals SET serving_version_id = ? WHERE slug = ?`, `${w.to}-v2`, w.to),
          expect: (d) => expect(d).toMatchObject({ outcome: 'dispatch', outboundHosts: ['two.example'] }),
        },
        {
          name: 'the target runs its bound version on that version’s own script',
          change: () => sql.exec(`UPDATE scopes SET serving_ref = NULL WHERE scope_id = ?`, w.target),
          expect: (d) => expect(d).toMatchObject({ outcome: 'dispatch', deploymentRef: `${w.to}-v1`, outboundHosts: ['one.example'] }),
        },
        {
          name: 'that version’s manifest changes',
          change: () =>
            sql.exec(`UPDATE vertical_versions SET manifest_json = ? WHERE id = ?`, JSON.stringify({ outbound: ['three.example'] }), `${w.to}-v1`),
          expect: (d) => expect(d).toMatchObject({ outcome: 'dispatch', outboundHosts: ['three.example'] }),
        },
        {
          // K-64, #3625: the earliest install is the app's home scope in the tenant, and it answers.
          name: 'a second instance installed later: the home scope still answers',
          change: () =>
            sql.exec(
              `INSERT INTO scopes (scope_id, tenant_id, slug, kind, name, vertical, vertical_version_id, serving_ref, created_at)
               VALUES (?, ?, 's-second', 'install', 'S', ?, ?, ?, ?)`,
              second, w.tenant, w.to, `${w.to}-v1`, `${w.to}-serving`, LATER,
            ),
          expect: (d) => expect(d).toMatchObject({ outcome: 'dispatch', scopeId: w.target }),
        },
        {
          // The binding moves the published answer onto the instance it names.
          name: 'the caller binds the second instance, and the router asks again',
          change: () => {
            sql.exec(
              `INSERT INTO peer_bindings (tenant_id, caller_scope_id, vertical, target_scope_id) VALUES (?, ?, ?, ?)`,
              w.tenant, w.caller, w.to, second,
            );
            ask();
          },
          expect: (d) => expect(d).toMatchObject({ outcome: 'dispatch', scopeId: second }),
        },
        {
          name: 'the bound instance suspended',
          change: () => sql.exec(`UPDATE scopes SET status = 'suspended' WHERE scope_id = ?`, second),
          expect: (d) => expect(d).toMatchObject({ outcome: 'refused', code: 'conflict' }),
        },
        {
          name: 'the binding cleared and the second instance reaped: one instance again, asked again',
          change: () => {
            sql.exec(`DELETE FROM peer_bindings WHERE caller_scope_id = ?`, w.caller);
            sql.exec(`DELETE FROM scopes WHERE scope_id = ?`, second);
            ask();
          },
          expect: (d) => expect(d).toMatchObject({ outcome: 'dispatch', scopeId: w.target }),
        },
        {
          name: 'the caller suspended',
          change: () => sql.exec(`UPDATE scopes SET status = 'suspended' WHERE scope_id = ?`, w.caller),
          expect: (d) => expect(d).toMatchObject({ outcome: 'refused', code: 'forbidden' }),
        },
        {
          name: 'the caller live again and asked, then its tenant suspended',
          change: () => {
            sql.exec(`UPDATE scopes SET status = 'active' WHERE scope_id = ?`, w.caller);
            ask();
            sql.exec(`UPDATE tenants SET status = 'suspended' WHERE tenant_id = ?`, w.tenant);
          },
          expect: (d) => expect(d).toMatchObject({ outcome: 'refused', code: 'forbidden' }),
        },
      ];
      for (const step of steps) {
        step.change();
        await dir.settleRouteReadModel();
        const direct = await decide(w.peer, w.to, dir.peerCallTarget(w.tenant, w.caller, w.from, w.to));
        step.expect(direct);
        // A dispatch is published and decides the same; a refusal is not in KV at all.
        expect(await fromModel(w), step.name).toEqual(direct.outcome === 'dispatch' ? direct : 'miss');
      }
    });
  });

  it('never publishes a call to or from a residency-pinned scope (K-36)', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const w = seed(state.storage.sql, { jurisdiction: 'eu' });
      expect(dir.peerCallTarget(w.tenant, w.caller, w.from, w.to, { publish: true })).toMatchObject({ outcome: 'resolved' });
      await dir.settleRouteReadModel();
      expect(await env.TEST_ROUTES.get(peerCallKvKey(w.key))).toBeNull();
      // Pinned after it was published: the entry goes.
      state.storage.sql.exec(`UPDATE scopes SET jurisdiction = NULL WHERE scope_id = ?`, w.target);
      dir.peerCallTarget(w.tenant, w.caller, w.from, w.to, { publish: true });
      await dir.settleRouteReadModel();
      expect(await env.TEST_ROUTES.get(peerCallKvKey(w.key))).not.toBeNull();
      state.storage.sql.exec(`UPDATE scopes SET jurisdiction = 'eu' WHERE scope_id = ?`, w.caller);
      await dir.settleRouteReadModel();
      expect(await env.TEST_ROUTES.get(peerCallKvKey(w.key))).toBeNull();
    });
  });

  it('is inert until a router asks: no peer key is queued, and adding its triggers re-marks no route', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const sql = state.storage.sql;
      const w = seed(sql);
      // An answer read without `publish`, as every router with PEER_READ_MODEL off reads it.
      dir.peerCallTarget(w.tenant, w.caller, w.from, w.to);
      await dir.settleRouteReadModel();
      sql.exec(`UPDATE scopes SET status = 'suspended' WHERE scope_id = ?`, w.target);
      const peerKeys = () => sql.exec(`SELECT COUNT(*) AS n FROM route_read_model_outbox WHERE key >= 'c:' AND key < 'c;'`).one()['n'];
      expect(peerKeys()).toBe(0);
      await dir.settleRouteReadModel();
      expect(await env.TEST_ROUTES.get(peerCallKvKey(w.key))).toBeNull();

      // The deploy that brings the peer triggers to a directory whose routes are published.
      for (const { name } of sql.exec(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'rrm_peer_*'`).toArray()) {
        sql.exec(`DROP TRIGGER ${String(name)}`);
      }
      const unused: RouteKvWriter = { get: async () => null, put: async () => {}, delete: async () => {} };
      expect(new RouteReadModelPublisher(sql, unused).install()).toBe(false);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM route_read_model_outbox`).one()['n']).toBe(0);
    });
  });

  it('a call that names a scope has an answer of its own, gone once the caller may not name it (D-96)', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const sql = state.storage.sql;
      const w = seed(sql);
      const second = ulid();
      sql.exec(
        `INSERT INTO scopes (scope_id, tenant_id, slug, kind, name, vertical, vertical_version_id, serving_ref, created_at)
         VALUES (?, ?, 's-second', 'install', 'S', ?, ?, ?, ?)`,
        second, w.tenant, w.to, `${w.to}-v1`, `${w.to}-serving`, LATER,
      );
      const named = { ...w, key: { ...w.key, scopeId: second } };
      const reached = async (x: World) => {
        const row = await readModelPeerCallReader({ kv: env.TEST_ROUTES, cache: new RouteMemoryCache() })(x.key);
        return row === 'miss' ? 'miss' : row.target?.scope_id;
      };
      dir.peerCallTarget(w.tenant, w.caller, w.from, w.to, { publish: true });
      dir.peerCallTarget(w.tenant, w.caller, w.from, w.to, { publish: true, scopeId: second });
      await dir.settleRouteReadModel();
      expect([await reached(w), await reached(named)]).toEqual([w.target, second]);
      sql.exec(`INSERT INTO peer_bindings (tenant_id, caller_scope_id, vertical, target_scope_id) VALUES (?, ?, ?, ?)`, w.tenant, w.caller, w.to, w.target);
      await dir.settleRouteReadModel();
      expect([await reached(w), await reached(named)]).toEqual([w.target, 'miss']);
    });
  });

  it('one owner of both apps is the directory\'s answer, published and decided alike; no owner or two never are (D-96)', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const sql = state.storage.sql;
      const team = ulid();
      const worlds = [seed(sql, { owners: [team, team] }), seed(sql, { owners: [null, null] }), seed(sql, { owners: [team, ulid()] })];
      const asked = worlds.map((w) => dir.peerCallTarget(w.tenant, w.caller, w.from, w.to, { publish: true }).oneOwner);
      await dir.settleRouteReadModel();
      const decided = await Promise.all(worlds.map(async (w) => {
        const d = await fromModel(w);
        return d === 'miss' || d.outcome !== 'dispatch' ? d : d.oneOwner;
      }));
      expect({ asked, decided }).toEqual({ asked: [true, undefined, undefined], decided: [true, undefined, undefined] });
    });
  });

  it('seeds person-only peer delegations from serving manifests, including same-owner writes (D-96)', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const sql = state.storage.sql;
      const owner = ulid();
      const reader = seed(sql, { owners: [owner, ulid()] });
      const writer = seed(sql, { owners: [owner, owner] });
      const mcpOnly = seed(sql);
      await dir.settleRouteReadModel();
      const get = (key: PeerCallKey) => env.TEST_ROUTES.get(peerCallKvKey(key), 'json');
      expect(await get(reader.key)).toBeNull();
      expect(await get(writer.key)).toBeNull();
      for (const [w, channel] of [[reader, 'peer'], [writer, 'peer'], [mcpOnly, 'mcp']] as const) {
        const manifest = { registry: { delegations: [{ actor: w.from, permissions: ['items:read'], channels: [channel] }] } };
        // A serving promote can add a delegation without updating either scope.
        sql.exec('UPDATE vertical_versions SET manifest_json = ? WHERE id = ?', JSON.stringify(manifest), `${w.to}-v2`);
        sql.exec('UPDATE verticals SET serving_version_id = ? WHERE slug = ?', `${w.to}-v2`, w.to);
      }
      await dir.settleRouteReadModel();
      expect(await get(reader.key)).toMatchObject({ target: { scope_id: reader.target } });
      expect(await get(reader.key)).not.toHaveProperty('one_owner');
      expect(await get({ ...reader.key, scopeId: reader.target })).toMatchObject({ target: { scope_id: reader.target } });
      expect(await get(writer.key)).toMatchObject({ one_owner: true, target: { scope_id: writer.target } });
      expect(await get({ ...writer.key, scopeId: writer.target })).toMatchObject({ one_owner: true });
      expect(await get(mcpOnly.key)).toBeNull();
    });
  });

  it('prepublishes both routes of a marked people binding and moves write authority to the new host (D-96)', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const sql = state.storage.sql;
      const w = seed(sql);
      const secondHost = ulid();
      sql.exec(
        `INSERT INTO scopes (scope_id, tenant_id, slug, kind, name, vertical, vertical_version_id, serving_ref, created_at)
         VALUES (?, ?, 's-second', 'install', 'S', ?, ?, ?, ?)`,
        secondHost, w.tenant, w.from, `${w.from}-v1`, `${w.from}-serving`, LATER,
      );
      const reverse = { tenantId: w.tenant, callerScopeId: w.target, callerVertical: w.to, vertical: w.from };
      const second = { ...w.key, callerScopeId: secondHost };
      const kv = (key: PeerCallKey) => env.TEST_ROUTES.get(peerCallKvKey(key), 'json');
      sql.exec(
        'INSERT INTO peer_bindings (tenant_id, caller_scope_id, vertical, target_scope_id) VALUES (?, ?, ?, ?)',
        w.tenant, w.target, w.from, w.caller,
      );
      await dir.settleRouteReadModel();
      expect(await kv(w.key)).toBeNull();
      sql.exec('UPDATE peer_bindings SET people = 1 WHERE caller_scope_id = ?', w.target);
      await dir.settleRouteReadModel();
      expect(await kv(w.key)).toMatchObject({ bound_host: true, target: { scope_id: w.target } });
      expect(await kv({ ...w.key, scopeId: w.target })).toMatchObject({ bound_host: true });
      expect(await kv(reverse)).toMatchObject({ target: { scope_id: w.caller } });
      expect(await kv(reverse)).not.toHaveProperty('bound_host');
      expect(await kv({ ...reverse, scopeId: w.caller })).toMatchObject({ target: { scope_id: w.caller } });
      expect(await kv(second)).toBeNull();

      sql.exec('UPDATE peer_bindings SET target_scope_id = ? WHERE caller_scope_id = ?', secondHost, w.target);
      await dir.settleRouteReadModel();
      expect(await kv(w.key)).not.toHaveProperty('bound_host');
      expect(await kv({ ...w.key, scopeId: w.target })).not.toHaveProperty('bound_host');
      expect(await kv(second)).toMatchObject({ bound_host: true });
      expect(await kv(reverse)).toMatchObject({ target: { scope_id: secondHost } });
      expect(await kv({ ...reverse, scopeId: w.caller })).toBeNull();

      sql.exec('UPDATE peer_bindings SET invalidated = 1 WHERE caller_scope_id = ?', w.target);
      await dir.settleRouteReadModel();
      expect(await kv(second)).toMatchObject({ target: { scope_id: w.target } });
      expect(await kv(second)).not.toHaveProperty('bound_host');
    });
  });

  it('publishes people bindings and their bare peer names for a long tenant slug (D-96)', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const sql = state.storage.sql;
      const teamSlug = `long-team-${ulid().toLowerCase()}-${'a'.repeat(32)}`;
      const w = seed(sql, { teamSlug });
      sql.exec(
        'INSERT INTO peer_bindings (tenant_id, caller_scope_id, vertical, target_scope_id, people) VALUES (?, ?, ?, ?, 1)',
        w.tenant, w.target, w.from, w.caller,
      );
      await dir.settleRouteReadModel();
      const bare = { ...w.key, vertical: w.to.slice(teamSlug.length + 1) };
      const get = (key: PeerCallKey) => env.TEST_ROUTES.get(peerCallKvKey(key), 'json');
      expect(await get(w.key)).toMatchObject({ bound_host: true });
      expect(await get(bare)).toMatchObject({ bound_host: true });

      sql.exec('UPDATE scopes SET serving_ref = NULL WHERE scope_id = ?', w.target);
      new RouteReadModelPublisher(sql, env.TEST_ROUTES).markAll();
      await dir.settleRouteReadModel();
      expect(await get({ ...bare, scopeId: w.target })).toMatchObject({
        bound_host: true,
        target: { dispatch: { kind: 'version' } },
      });
    });
  });

  it('a call the router misses is published on its first ask, across requests', async () => {
    const w = await runInDurableObject(stub(), async (instance, state) => {
      const world = seed(state.storage.sql);
      await (instance as unknown as Directory).settleRouteReadModel();
      return world;
    });
    // Real requests through the router's resolver: none of them meets a stub an earlier one created.
    const url = `https://router.test/peer-read-model?target=${encodeURIComponent(w.to)}&caller=${encodeURIComponent(JSON.stringify(w.peer))}`;
    for (let i = 0; i < 3; i++) {
      const res = await SELF.fetch(url);
      expect(await res.json()).toMatchObject({ outcome: 'dispatch', scopeId: w.target });
    }
    await runInDurableObject(stub(), async (instance) => (instance as unknown as Directory).settleRouteReadModel());
    expect(await env.TEST_ROUTES.get(peerCallKvKey(w.key), 'json')).toMatchObject({ peer: true, target: { scope_id: w.target } });
  });
});

/**
 * K-72's peer row, judged: `PEER_READ_MODEL=compare` run through the router's own resolver against
 * the real directory and KV, on one timeline with a manual clock. Every call names the outcome and
 * the path the read model answered from, and `peerReadEvidence` — the judge the owner runs over
 * production's lines — reads the whole run. To read its report:
 *
 *   pnpm --filter @substrat-run/adapter-cloudflare exec vitest run test/peer-read-model.test.ts \
 *     -t 'K-72 peer parity' --silent=false --disableConsoleIntercept
 */
describe('K-72 peer parity: PEER_READ_MODEL=compare against the directory', () => {
  it('warm and cold caches, a policy and a route change, and revoked access agree, stale only within the bound', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const sql = state.storage.sql;
      const w = seed(sql);
      // The router's resolver over this directory: the real method, on the real instance.
      const directory = {
        idFromName: () => 'id',
        get: () => ({ peerCallTarget: async (...a: Parameters<Directory['peerCallTarget']>) => dir.peerCallTarget(...a) }),
      } as unknown as DurableObjectNamespace;
      const reports: PeerReadModelComparison[] = [];
      const start = Date.parse(AT);
      let t = start;
      const warm = new RouteMemoryCache();
      const resolve = (cache: RouteMemoryCache) =>
        createPeerCallResolver(directory, { kv: env.TEST_ROUTES, cache, mode: 'compare', report: (c) => reports.push(c), now: () => t });
      const second = ulid();

      type Step =
        | { at: number; change: string; run: () => void }
        | { at: number; cache: 'warm' | 'cold'; expect: [PeerReadModelComparison['outcome'], PeerReadModelComparison['path']] };
      // Seconds from the start. Memory keeps an entry 180 s from the read that filled it.
      const steps: Step[] = [
        { at: 0, cache: 'warm', expect: ['miss', 'kv'] }, // the first ask publishes
        { at: 1, cache: 'warm', expect: ['agree', 'kv'] }, // memory filled at 1 s, until 181 s
        { at: 2, cache: 'warm', expect: ['agree', 'memory'] },
        { at: 3, cache: 'cold', expect: ['agree', 'kv'] },
        {
          at: 10,
          change: 'policy: the target vertical is promoted (its serving policy moves)',
          run: () => sql.exec(`UPDATE verticals SET serving_version_id = ? WHERE slug = ?`, `${w.to}-v2`, w.to),
        },
        { at: 11, cache: 'warm', expect: ['mismatch', 'memory'] },
        { at: 12, cache: 'cold', expect: ['agree', 'kv'] },
        { at: 100, cache: 'warm', expect: ['mismatch', 'memory'] },
        { at: 182, cache: 'warm', expect: ['agree', 'kv'] }, // memory filled at 182 s, until 362 s
        { at: 183, cache: 'warm', expect: ['agree', 'memory'] },
        {
          at: 200,
          change: 'route: a second instance installed, and the caller bound to it',
          run: () => {
            sql.exec(
              `INSERT INTO scopes (scope_id, tenant_id, slug, kind, name, vertical, vertical_version_id, serving_ref, created_at)
               VALUES (?, ?, ?, 'install', 'S', ?, ?, ?, ?)`,
              second, w.tenant, `s-${second.toLowerCase()}`, w.to, `${w.to}-v1`, `${w.to}-serving`, AT,
            );
            sql.exec(
              `INSERT INTO peer_bindings (tenant_id, caller_scope_id, vertical, target_scope_id) VALUES (?, ?, ?, ?)`,
              w.tenant, w.caller, w.to, second,
            );
          },
        },
        { at: 201, cache: 'warm', expect: ['mismatch', 'memory'] },
        { at: 202, cache: 'cold', expect: ['agree', 'kv'] },
        { at: 363, cache: 'warm', expect: ['agree', 'kv'] }, // memory filled at 363 s, until 543 s
        {
          at: 400,
          change: 'revoked: the caller suspended',
          run: () => sql.exec(`UPDATE scopes SET status = 'suspended' WHERE scope_id = ?`, w.caller),
        },
        { at: 401, cache: 'warm', expect: ['mismatch', 'memory'] },
        { at: 402, cache: 'cold', expect: ['agree', 'kv'] }, // the entry is gone and the directory refuses
        { at: 544, cache: 'warm', expect: ['agree', 'kv'] },
        {
          at: 600,
          change: 'granted again: the caller live (no refusal is published, so nothing holds it up)',
          run: () => sql.exec(`UPDATE scopes SET status = 'active' WHERE scope_id = ?`, w.caller),
        },
        { at: 601, cache: 'warm', expect: ['miss', 'kv'] },
        { at: 602, cache: 'warm', expect: ['agree', 'kv'] }, // memory filled at 602 s, until 782 s
        {
          at: 700,
          change: 'revoked: the tenant suspended',
          run: () => sql.exec(`UPDATE tenants SET status = 'suspended' WHERE tenant_id = ?`, w.tenant),
        },
        { at: 701, cache: 'warm', expect: ['mismatch', 'memory'] },
        { at: 702, cache: 'cold', expect: ['agree', 'kv'] },
        { at: 783, cache: 'warm', expect: ['agree', 'kv'] },
      ];

      for (const step of steps) {
        t = start + step.at * 1000;
        if ('change' in step) {
          step.run();
        } else {
          const before = reports.length;
          await resolve(step.cache === 'warm' ? warm : new RouteMemoryCache())(w.peer, w.to);
          expect(reports.length, `${step.at} s`).toBe(before + 1);
          const r = reports[before]!;
          expect([r.outcome, r.path], `${step.at} s, ${step.cache}`).toEqual(step.expect);
          expect(r.at).toBe(new Date(t).toISOString());
        }
        await dir.settleRouteReadModel();
      }

      const evidence = peerReadEvidence({ comparisons: reports });
      const report = renderPeerReadEvidence(evidence, new Map([[`${w.tenant}/${w.caller}/${w.from}/${w.to}`, 'caller → target']]));
      console.log(report);
      expect(evidence.parity, report).toBe(true);
      expect(evidence.seen).toEqual({ revocations: 2, changes: 2, grants: 1 });
      expect(evidence.runs.map((r) => [r.kind, r.spanMs / 1000, r.converged])).toEqual([
        ['change', 89, true],
        ['change', 0, true],
        ['revocation', 0, true],
        ['revocation', 0, true],
      ]);
    });
  });
});

/**
 * #3707: `PEER_READ_MODEL=on` through the router's own resolver against the real directory and KV.
 * Each read names where its answer came from and, when the directory answered, why; the judge the
 * owner runs over an `on` window reads the whole run. To read its report, as above with `-t 'on'`.
 */
describe('#3707: PEER_READ_MODEL=on says where every peer answer came from', () => {
  it('a first ask, KV, memory, a pinned call and a refusal, each named, and the window established', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const sql = state.storage.sql;
      const w = seed(sql);
      const pinned = seed(sql, { jurisdiction: 'eu' });
      // Asked as `off` asks, and as `compare` asks (to publish), the answer is the row it always was;
      // only `on`'s ask (`explain`) is told a pinned call is pinned.
      const ask = (x: World, opts?: { publish?: boolean; explain?: boolean }) => dir.peerCallTarget(x.tenant, x.caller, x.from, x.to, opts);
      expect(ask(pinned)).toEqual(ask(pinned, { publish: true }));
      expect(ask(pinned, { publish: true })).not.toHaveProperty('pinned');
      expect(ask(pinned, { publish: true, explain: true })).toEqual({ ...ask(pinned), pinned: true });
      expect(ask(w, { publish: true, explain: true })).not.toHaveProperty('pinned');
      await dir.settleRouteReadModel();
      // A fresh key: the asks above published `w`'s answer, so a second world is the first ask.
      const v = seed(sql);
      const directory = {
        idFromName: () => 'id',
        get: () => ({ peerCallTarget: async (...a: Parameters<Directory['peerCallTarget']>) => dir.peerCallTarget(...a) }),
      } as unknown as DurableObjectNamespace;
      const reads: PeerReadModelOnRead[] = [];
      const start = Date.parse(AT);
      let t = start;
      const resolve = (cache: RouteMemoryCache) =>
        createPeerCallResolver(directory, { kv: env.TEST_ROUTES, cache, mode: 'on', observe: (r) => reads.push(r), now: () => t });
      const warm = new RouteMemoryCache();

      const steps: Array<{ at: number; world: World; cache: RouteMemoryCache; expect: [string, string, string | undefined] }> = [
        { at: 0, world: v, cache: new RouteMemoryCache(), expect: ['directory', 'dispatch', 'unpublished'] },
        { at: 1, world: v, cache: warm, expect: ['kv', 'dispatch', undefined] }, // published by the first ask
        { at: 2, world: v, cache: warm, expect: ['memory', 'dispatch', undefined] },
        { at: 3, world: pinned, cache: new RouteMemoryCache(), expect: ['directory', 'dispatch', 'pinned'] },
      ];
      for (const step of steps) {
        t = start + step.at * 1000;
        const before = reads.length;
        await resolve(step.cache)(step.world.peer, step.world.to);
        expect(reads.length, `${step.at} s`).toBe(before + 1);
        const r = reads[before]!;
        expect([r.source, r.outcome, r.reason], `${step.at} s`).toEqual(step.expect);
        expect([r.mode, r.key, r.at]).toEqual(['on', step.world.key, new Date(t).toISOString()]);
        expect(r.durationMs, `${step.at} s`).toBe(0); // the injected clock does not move over the lookup
        await dir.settleRouteReadModel();
      }
      // Revoked: the caller suspended. Its entry goes, and a cold isolate meets the directory's refusal.
      sql.exec(`UPDATE scopes SET status = 'suspended' WHERE scope_id = ?`, v.caller);
      await dir.settleRouteReadModel();
      t = start + 10_000;
      expect(await resolve(new RouteMemoryCache())(v.peer, v.to)).toMatchObject({ outcome: 'refused' });
      expect(reads.at(-1)).toMatchObject({ source: 'directory', outcome: 'refused', reason: 'refusal' });

      const evidence = peerOnReadEvidence({ onReads: reads });
      const report = renderPeerOnReadEvidence(evidence);
      console.log(report);
      expect(evidence.established, report).toBe(true);
      expect(evidence.bySource).toEqual({ memory: 1, kv: 1, directory: 3 });
      expect(evidence.fallbacks.map((f) => [f.reason, f.count])).toEqual([['unpublished', 1], ['pinned', 1], ['refusal', 1]]);
    });
  });

  // K-63: an install's call to the app it takes its people from. The people binding is the only way to it:
  // no switch turns the refusal on, and nothing answers an unbound master by name.
  it('refuses a call to the people master the tenant did not bind as one, in the directory and in the read model alike', async () => {
    await runInDurableObject(stub(), async (instance, state) => {
      const dir = instance as unknown as Directory;
      const sql = state.storage.sql;
      const w = seed(sql);
      const takesPeople = (master: string | null) =>
        sql.exec(`UPDATE vertical_versions SET manifest_json = ? WHERE id = ?`,
          JSON.stringify({ outbound: [], calls: [w.to], ...(master ? { people: { master } } : {}) }), `${w.from}-v1`);
      const read = (opts: { scopeId?: string; serving?: string } = {}, to = w.to) => readPeerCallTarget(sql, w.tenant, w.caller, w.from, to, opts).row;
      const entry = () => computeRouteReadModelEntry(sql, peerCallEntryKey(w.key));
      const bind = (people: 1 | null) => {
        sql.exec(`DELETE FROM peer_bindings WHERE caller_scope_id = ?`, w.caller);
        sql.exec(`INSERT INTO peer_bindings (tenant_id, caller_scope_id, vertical, target_scope_id, people) VALUES (?, ?, ?, ?, ?)`,
          w.tenant, w.caller, w.to, w.target, people);
      };

      // A caller that takes its people from nobody, or from another app, is not judged.
      for (const master of [null, 'elsewhere']) {
        takesPeople(master);
        expect(read()).toMatchObject({ outcome: 'resolved', target: { scope_id: w.target } });
      }
      takesPeople(w.to);
      // No binding, and a binding that does not record the master, are both refused with no target: by the
      // directory this test's environment sets no switch for, by the row read, and in the read model.
      for (const people of [undefined, null] as const) {
        if (people === null) bind(null);
        expect(dir.peerCallTarget(w.tenant, w.caller, w.from, w.to)).toMatchObject({ outcome: 'master-unbound', target: null });
        expect(read()).toMatchObject({ outcome: 'master-unbound', target: null });
        expect(entry()).toBeNull();
      }
      expect(await decide(w.peer, w.to, read())).toMatchObject({ outcome: 'refused', code: 'conflict', message: expect.stringMatching(/people master/) });
      // A call naming the master's scope (D-96) is told the same, not that no such scope exists.
      const unbound = read();
      const naming = createPeerCallResolver({ idFromName: () => 'id', get: () => ({ peerCallTarget: async () => unbound }) } as unknown as DurableObjectNamespace);
      expect(await naming(w.peer, w.to, w.target)).toMatchObject({ outcome: 'refused', code: 'conflict', message: expect.stringMatching(/people master/) });
      bind(1);
      expect(dir.peerCallTarget(w.tenant, w.caller, w.from, w.to)).toMatchObject({ outcome: 'resolved', target: { scope_id: w.target } });
      expect(read()).toMatchObject({ outcome: 'resolved', target: { scope_id: w.target } });
      expect(entry()).toMatchObject({ target: { scope_id: w.target } });
      // A tenant running the master's app and its own pinned app of the same name runs two apps: a call to
      // the pinned one is not a call to the master, though one name spells the other.
      const slug = (sql.exec(`SELECT slug FROM tenants WHERE tenant_id = ?`, w.tenant).one() as { slug: string }).slug;
      const pinnedApp = `${slug}/${w.to}`;
      const pinned = ulid();
      sql.exec(
        `INSERT INTO scopes (scope_id, tenant_id, slug, kind, name, vertical, vertical_version_id, serving_ref, created_at)
         VALUES (?, ?, ?, 'install', 'S', ?, ?, ?, ?)`,
        pinned, w.tenant, `s-${pinned.toLowerCase()}`, pinnedApp, `${w.to}-v1`, `${w.to}-serving`, LATER,
      );
      sql.exec(`DELETE FROM peer_bindings WHERE caller_scope_id = ?`, w.caller);
      expect(read({}, pinnedApp)).toMatchObject({ outcome: 'resolved', target: { scope_id: pinned } });
      expect(read()).toMatchObject({ outcome: 'master-unbound' });
      for (const [name, id] of [[w.to, w.target], [pinnedApp, pinned]] as const) {
        sql.exec(`DELETE FROM peer_bindings WHERE caller_scope_id = ?`, w.caller);
        sql.exec(`INSERT INTO peer_bindings (tenant_id, caller_scope_id, vertical, target_scope_id, people) VALUES (?, ?, ?, ?, 1)`,
          w.tenant, w.caller, name, id);
        expect(read()).toMatchObject({ outcome: 'resolved', target: { scope_id: id } });
        expect(entry()).toMatchObject({ target: { scope_id: id } });
        expect(read({ scopeId: id }).outcome).toBe('resolved');
      }
      // Bound to the pinned app, the master's own scope named is not this caller's master install; the install
      // the caller serves (D-96) is asked about a person by the serving rule, and is not judged here.
      expect(read({ scopeId: w.target }).outcome).toBe('not-installed');
      expect(read({ scopeId: w.target, serving: w.target })).toMatchObject({ outcome: 'resolved', target: { scope_id: w.target }, asks: 'person' });
      // A binding whose install went away, or was invalidated, is refused as before: never another master's answer.
      sql.exec(`UPDATE peer_bindings SET invalidated = 1 WHERE caller_scope_id = ?`, w.caller);
      expect(read()).toMatchObject({ outcome: 'bound-unavailable', target: null });
      expect(entry()).toBeNull();
      sql.exec(`UPDATE peer_bindings SET invalidated = 0, target_scope_id = ? WHERE caller_scope_id = ?`, ulid(), w.caller);
      expect(read()).toMatchObject({ outcome: 'bound-unavailable', target: null });
      sql.exec(`DELETE FROM peer_bindings WHERE caller_scope_id = ?`, w.caller);
      sql.exec(`DELETE FROM scopes WHERE scope_id = ?`, pinned);
      takesPeople(null);

      // A directory whose peer answers were published under the old position (`off`, before the switch
      // went) re-marks every one of them once, on the first install of the publisher after this release.
      // Absent any position, nothing was published under a rule, but the answers are computed again too.
      const kv: RouteKvWriter = { get: async () => null, put: async () => undefined, delete: async () => undefined };
      const queued = () => (sql.exec(`SELECT COUNT(*) AS n FROM route_read_model_outbox WHERE key >= 'c:' AND key < 'c;'`).one() as { n: number }).n;
      const position = () => (sql.exec(`SELECT after FROM route_read_model_cursor WHERE source = 'people-master-binding'`).toArray()[0] as { after: string } | undefined)?.after;
      const apply = () => new RouteReadModelPublisher(sql, kv).applyPeopleMasterPosition();
      sql.exec(`INSERT INTO route_read_model_published (key, digest, at) VALUES (?, 'd', ?)`, peerCallEntryKey(w.key), AT);
      for (const held of ['off', undefined]) {
        sql.exec(`DELETE FROM route_read_model_outbox WHERE key >= 'c:' AND key < 'c;'`);
        sql.exec(`DELETE FROM route_read_model_cursor WHERE source = 'people-master-binding'`);
        if (held) sql.exec(`INSERT INTO route_read_model_cursor (source, after) VALUES ('people-master-binding', ?)`, held);
        expect(apply()).toBe(true);
        expect(queued()).toBeGreaterThan(0);
        expect(position()).toBe('enforce');
        sql.exec(`DELETE FROM route_read_model_outbox WHERE key >= 'c:' AND key < 'c;'`);
        expect(apply()).toBe(false);
        expect(queued()).toBe(0);
      }
      sql.exec(`DELETE FROM route_read_model_published WHERE key = ?`, peerCallEntryKey(w.key));
    });
  });

  // K-63: the answer reads the caller's people master off the version its serving script runs.
  it("re-marks a published peer answer when the caller's app is promoted, since its people master may move", async () => {
    await runInDurableObject(stub(), async (_instance, state) => {
      const sql = state.storage.sql;
      const w = seed(sql);
      const key = peerCallEntryKey(w.key);
      const queued = () => sql.exec(`SELECT COUNT(*) AS n FROM route_read_model_outbox WHERE key = ?`, key).one() as { n: number };
      sql.exec(`INSERT INTO route_read_model_published (key, digest, at) VALUES (?, 'd', ?)`, key, AT);
      sql.exec(`DELETE FROM route_read_model_outbox WHERE key = ?`, key);
      // The caller runs on its app's serving script; a promote of the caller's app is what moves its master.
      sql.exec(`UPDATE vertical_versions SET manifest_json = ? WHERE id = ?`, JSON.stringify({ outbound: [], calls: [w.to], people: { master: w.to } }), `${w.from}-v2`);
      sql.exec(`DELETE FROM route_read_model_outbox WHERE key = ?`, key);
      sql.exec(`UPDATE verticals SET serving_version_id = ? WHERE slug = ?`, `${w.from}-v2`, w.from);
      expect(queued().n).toBeGreaterThan(0);
      expect(readPeerCallTarget(sql, w.tenant, w.caller, w.from, w.to).row.outcome).toBe('master-unbound');
      sql.exec(`DELETE FROM route_read_model_published WHERE key = ?`, key);
      sql.exec(`DELETE FROM route_read_model_outbox WHERE key = ?`, key);
    });
  });
});
