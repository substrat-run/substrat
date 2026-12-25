/**
 * `applyProjection` writes only the difference between the snapshot and what the scope stores.
 *
 * It used to delete and reinsert every tenant tuple, role, identity link, entitlement and sealing
 * key of the tenant on every fan-out and every reconcile, about four rows written per tuple even
 * when nothing had changed. The rows are counted here by the scope-work meter (#3316) on
 * `MeteredScopeDO`, the same cursors a hosted scope reports. The diff is taken against the STORED
 * rows, so a scope that drifted is repaired by the next reconcile; and the old full replace,
 * kept below as `oldProjection`, is the oracle the new body must agree with on random sequences.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { permissionKey, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { seatScopeTuple, ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { SCOPE_WORK_POINTS } from './worker.js';

type Role = { role_key: string; permissions: string; source: string; holder?: 'person' | 'system' | null };
type Tuple = { subject: string; relation: string; object: string; expires_at: string | null; revoked_at: string | null };
type Entitlement = { entitlement_key: string; expires_at: string | null; quota: number | null; plan: string | null };
type Identity = { provider: string; external_id: string; principal_id: string; scope_id: string | null };
type ConnectionKey = { connection_id: string; provider: string; key_id: string; public_key: string };
type ScopeTuple = { subject: string; relation: string; object: string; expires_at: string | null };
type Snapshot = {
  roles: Role[];
  tuples: Tuple[];
  entitlements?: Entitlement[];
  scopeTuples?: ScopeTuple[];
  identities?: Identity[];
  connectionKeys?: ConnectionKey[];
};
type Projecting = {
  applyProjection(
    tenant: string,
    roles: Role[],
    tuples: Tuple[],
    entitlements?: Entitlement[],
    scopeTuples?: ScopeTuple[],
    identities?: Identity[],
    connectionKeys?: ConnectionKey[],
  ): Promise<unknown>;
};

const USE = permissionKey.parse('perm:use');
const g = globalThis as unknown as Record<symbol, unknown>;
type Point = { blobs: string[]; doubles: number[] };

const stubOf = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as unknown as Projecting;
const project = (ns: DurableObjectNamespace, s: ScopeId, t: TenantId, p: Snapshot) =>
  stubOf(ns, s).applyProjection(t, p.roles, p.tuples, p.entitlements, p.scopeTuples, p.identities, p.connectionKeys);

/** Rows the scope wrote while `run` ran, as its metered points report them. */
const rowsWritten = async (s: ScopeId, run: () => Promise<unknown>): Promise<number> => {
  const object = env.METERED_SCOPE.idFromName(s).toString();
  const mine = () => ((g[SCOPE_WORK_POINTS] ?? []) as Point[]).filter((p) => p.blobs[2] === object);
  const before = mine().length;
  await run();
  return mine()
    .slice(before)
    .reduce((n, p) => n + p.doubles[0]!, 0);
};

/** The projected tables of one tenant, in a stable order. A tombstone's time is read as "revoked". */
const tablesOf = (ns: DurableObjectNamespace, s: ScopeId, t: TenantId) =>
  runInDurableObject(ns.get(ns.idFromName(s)), (_i, state) => {
    const sql = state.storage.sql;
    const rows = (q: string, ...b: unknown[]) => sql.exec(q, ...b).toArray();
    return {
      roles: rows('SELECT role_key, permissions, source, holder, revoked_at IS NOT NULL AS revoked FROM _substrat_roles WHERE tenant_id = ? ORDER BY role_key', t),
      tuples: rows('SELECT subject, relation, object, expires_at, revoked_at FROM _substrat_tenant_tuples WHERE tenant_id = ? ORDER BY subject, relation, object', t),
      entitlements: rows('SELECT entitlement_key, expires_at, quota, plan FROM _substrat_entitlements WHERE tenant_id = ? ORDER BY entitlement_key', t),
      identities: rows('SELECT provider, external_id, principal_id, scope_id FROM _substrat_identity_links WHERE tenant_id = ? ORDER BY provider, external_id', t),
      keys: rows('SELECT connection_id, provider, key_id, public_key FROM _substrat_connection_keys WHERE tenant_id = ? ORDER BY connection_id', t),
      // The provision seat names the scope's own id; read it as SELF so two scopes compare.
      seats: rows('SELECT subject, relation, replace(object, ?, \'scope:SELF\') AS object, expires_at, revoked_at IS NOT NULL AS revoked FROM _substrat_tuples ORDER BY subject, relation, object', `scope:${s}`),
    };
  });

/** The full replace `applyProjection` ran before this change, verbatim, on the raw handle: the oracle. */
const oldProjection = (ns: DurableObjectNamespace, s: ScopeId, t: TenantId, p: Snapshot) =>
  runInDurableObject(ns.get(ns.idFromName(s)), (_i, state) =>
    state.storage.transactionSync(() => {
      const sql = state.storage.sql;
      sql.exec(`UPDATE _substrat_roles SET revoked_at = ? WHERE tenant_id = ? AND revoked_at IS NULL`, new Date().toISOString(), t);
      for (const r of p.roles) {
        sql.exec(
          `INSERT OR REPLACE INTO _substrat_roles (tenant_id, role_key, permissions, source, holder, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)`,
          t, r.role_key, r.permissions, r.source, r.holder === 'system' ? 'system' : r.holder == null ? null : 'person',
        );
      }
      sql.exec(`DELETE FROM _substrat_tenant_tuples WHERE tenant_id = ?`, t);
      for (const x of p.tuples) {
        sql.exec(
          `INSERT OR REPLACE INTO _substrat_tenant_tuples (tenant_id, subject, relation, object, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)`,
          t, x.subject, x.relation, x.object, x.expires_at, x.revoked_at,
        );
      }
      if (p.entitlements !== undefined) {
        sql.exec(`DELETE FROM _substrat_entitlements WHERE tenant_id = ?`, t);
        for (const e of p.entitlements) {
          sql.exec(
            `INSERT OR REPLACE INTO _substrat_entitlements (tenant_id, entitlement_key, expires_at, quota, plan) VALUES (?, ?, ?, ?, ?)`,
            t, e.entitlement_key, e.expires_at, e.quota, e.plan,
          );
        }
      }
      if (p.identities !== undefined) {
        sql.exec(`DELETE FROM _substrat_identity_links WHERE tenant_id = ?`, t);
        for (const i of p.identities) {
          sql.exec(
            `INSERT OR REPLACE INTO _substrat_identity_links (tenant_id, provider, external_id, principal_id, scope_id) VALUES (?, ?, ?, ?, ?)`,
            t, i.provider, i.external_id, i.principal_id, i.scope_id,
          );
        }
      }
      if (p.connectionKeys !== undefined) {
        sql.exec(`DELETE FROM _substrat_connection_keys WHERE tenant_id = ?`, t);
        for (const k of p.connectionKeys) {
          sql.exec(
            `INSERT OR REPLACE INTO _substrat_connection_keys (tenant_id, connection_id, provider, key_id, public_key) VALUES (?, ?, ?, ?, ?)`,
            t, k.connection_id, k.provider, k.key_id, k.public_key,
          );
        }
      }
      for (const st of p.scopeTuples ?? []) {
        const seat = seatScopeTuple(st.subject, st.relation, st.object, st.expires_at);
        sql.exec(seat.sql, ...seat.params);
      }
    }),
  );

/** The same hand edits on any scope: rows removed, changed and added behind the projection's back. */
const drift = (ns: DurableObjectNamespace, s: ScopeId, t: TenantId, n: number) =>
  runInDurableObject(ns.get(ns.idFromName(s)), (_i, state) => {
    const sql = state.storage.sql;
    sql.exec(`DELETE FROM _substrat_tenant_tuples WHERE rowid IN (SELECT rowid FROM _substrat_tenant_tuples WHERE tenant_id = ? ORDER BY subject, relation LIMIT 1)`, t);
    sql.exec(`UPDATE _substrat_tenant_tuples SET revoked_at = NULL WHERE tenant_id = ? AND revoked_at IS NOT NULL`, t);
    sql.exec(`INSERT OR REPLACE INTO _substrat_tenant_tuples (tenant_id, subject, relation, object, expires_at, revoked_at) VALUES (?, ?, 'role:stray', 'x', NULL, NULL)`, t, `stray-${n}`);
    sql.exec(`UPDATE _substrat_roles SET permissions = '["perm:widened"]' WHERE tenant_id = ?`, t);
    sql.exec(`UPDATE _substrat_roles SET revoked_at = NULL WHERE tenant_id = ?`, t);
    sql.exec(`INSERT OR REPLACE INTO _substrat_roles (tenant_id, role_key, permissions, source, holder, revoked_at) VALUES (?, 'stray', '[]', 'vertical', NULL, NULL)`, t);
    sql.exec(`UPDATE _substrat_entitlements SET quota = 999 WHERE tenant_id = ?`, t);
    sql.exec(`INSERT OR REPLACE INTO _substrat_entitlements (tenant_id, entitlement_key, expires_at, quota, plan) VALUES (?, 'stray', NULL, NULL, NULL)`, t);
    sql.exec(`UPDATE _substrat_identity_links SET principal_id = 'someone-else' WHERE tenant_id = ?`, t);
    sql.exec(`INSERT OR REPLACE INTO _substrat_identity_links (tenant_id, provider, external_id, principal_id, scope_id) VALUES (?, 'stray', 'x', 'p', NULL)`, t);
    sql.exec(`DELETE FROM _substrat_connection_keys WHERE tenant_id = ?`, t);
    sql.exec(`INSERT OR REPLACE INTO _substrat_connection_keys (tenant_id, connection_id, provider, key_id, public_key) VALUES (?, 'stray', 'p', 'k', 'pk')`, t);
  });

/** A world of `n` tenant tuples, beside a handful of each other projected row. */
const world = (owner: string, n: number): Snapshot => ({
  roles: [
    { role_key: 'office-admin', permissions: JSON.stringify([USE]), source: 'vertical' },
    { role_key: 'member', permissions: JSON.stringify([USE]), source: 'vertical', holder: 'person' },
    { role_key: 'robot', permissions: '[]', source: 'vertical', holder: 'system' },
  ],
  tuples: Array.from({ length: n }, (_, i) => ({ subject: `p-${i}`, relation: 'role:member', object: 'tenant', expires_at: null, revoked_at: null })),
  entitlements: [
    { entitlement_key: 'seats', expires_at: null, quota: 10, plan: 'team' },
    { entitlement_key: 'export', expires_at: '2030-01-01T00:00:00.000Z', quota: null, plan: null },
  ],
  identities: [
    { provider: 'oidc', external_id: 'owner', principal_id: owner, scope_id: null },
    { provider: 'oidc', external_id: 'p-0', principal_id: 'p-0', scope_id: null },
  ],
  connectionKeys: [{ connection_id: 'c-1', provider: 'acme', key_id: 'k-1', public_key: 'pk-1' }],
  scopeTuples: [{ subject: owner, relation: 'role:office-admin', object: 'scope', expires_at: null }],
});

describe('applyProjection writes only the difference', () => {
  const t = tenantId.parse(ulid());
  const owner = principalId.parse(ulid());
  const provision = (ns: DurableObjectNamespace, s: ScopeId) =>
    new CloudflareScopeHost({ scope: ns }).provisionScopeLocal({
      tenantId: t,
      scopeId: s,
      owner,
      roles: [{ key: 'office-admin', permissions: [USE], source: 'vertical' }],
      ownerRoleKey: 'office-admin',
    });
  const fresh = async (ns: DurableObjectNamespace = env.METERED_SCOPE) => {
    const s = scopeId.parse(ulid());
    await provision(ns, s);
    return s;
  };
  let s: ScopeId;
  beforeAll(async () => {
    s = await fresh();
  });

  it('an unchanged projection writes no row, however many tuples it carries', async () => {
    const big = world(owner, 60);
    await project(env.METERED_SCOPE, s, t, big);
    expect(await rowsWritten(s, () => project(env.METERED_SCOPE, s, t, big))).toBe(0);
  });

  it('one grant added writes that row, not the tenant', async () => {
    const base = world(owner, 60);
    await project(env.METERED_SCOPE, s, t, base);
    const grant: Tuple = { subject: 'newcomer', relation: 'role:member', object: 'tenant', expires_at: null, revoked_at: null };
    const written = await rowsWritten(s, () => project(env.METERED_SCOPE, s, t, { ...base, tuples: [...base.tuples, grant] }));
    expect(written).toBeGreaterThan(0);
    expect(written).toBeLessThanOrEqual(4);
    expect((await tablesOf(env.METERED_SCOPE, s, t)).tuples).toContainEqual(grant);
  });

  it('one grant revoked, by tombstone or by absence, writes that row and holds at once', async () => {
    const base = world(owner, 60);
    await project(env.METERED_SCOPE, s, t, base);
    const tombstoned = base.tuples.map((x, i) => (i === 3 ? { ...x, revoked_at: '2026-12-25T00:00:00.000Z' } : x));
    expect(await rowsWritten(s, () => project(env.METERED_SCOPE, s, t, { ...base, tuples: tombstoned }))).toBeLessThanOrEqual(4);
    expect((await tablesOf(env.METERED_SCOPE, s, t)).tuples).toContainEqual(tombstoned[3]);
    const absent = base.tuples.filter((_, i) => i !== 5);
    expect(await rowsWritten(s, () => project(env.METERED_SCOPE, s, t, { ...base, tuples: absent }))).toBeLessThanOrEqual(6);
    const after = (await tablesOf(env.METERED_SCOPE, s, t)).tuples;
    expect(after.some((x) => x.subject === 'p-5')).toBe(false);
    expect(after).toHaveLength(absent.length);
  });

  it('a reconcile repairs a scope that drifted from its stored rows', async () => {
    const base = world(owner, 8);
    await project(env.METERED_SCOPE, s, t, base);
    const want = await tablesOf(env.METERED_SCOPE, s, t);
    await drift(env.METERED_SCOPE, s, t, 0);
    expect(await tablesOf(env.METERED_SCOPE, s, t)).not.toEqual(want);
    await project(env.METERED_SCOPE, s, t, base);
    // The role the drift added is not deleted but tombstoned, as every dropped role is (#2531).
    const stray = { role_key: 'stray', permissions: '[]', source: 'vertical', holder: null, revoked: 1 };
    expect(await tablesOf(env.METERED_SCOPE, s, t)).toEqual({ ...want, roles: [...want.roles, stray] });
  });

  it('the old and the new way end in equal tables on random sequences', async () => {
    const seed = 0x5eed173;
    let state = seed;
    const rand = () => {
      // mulberry32: deterministic, so a failure replays.
      state = (state + 0x6d2b79f5) | 0;
      let x = Math.imul(state ^ (state >>> 15), 1 | state);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
    const some = <T>(xs: readonly T[]): T[] => xs.filter(() => rand() < 0.5);
    const maybe = <T>(make: () => T): T | undefined => (rand() < 0.3 ? undefined : make());
    const dates = [null, '2025-01-01T00:00:00.000Z', '2031-06-01T00:00:00.000Z'];
    const snapshot = (): Snapshot => {
      const roles: Role[] = some(['office-admin', 'member', 'auditor', 'robot', 'guest']).map((k) => ({
        role_key: k,
        permissions: pick(['[]', JSON.stringify([USE]), '["perm:read"]']),
        source: pick(['vertical', 'tenant']),
        holder: pick([undefined, null, 'person', 'system'] as const),
      }));
      const tuples: Tuple[] = [];
      for (const subject of ['p-0', 'p-1', 'p-2', owner])
        for (const relation of ['role:member', 'role:auditor', 'role:office-admin'])
          if (rand() < 0.4) tuples.push({ subject, relation, object: pick(['tenant', 'org:1']), expires_at: pick(dates), revoked_at: pick([null, null, '2026-01-01T00:00:00.000Z']) });
      // A duplicate key in one snapshot: the later row wins, as INSERT OR REPLACE had it.
      if (tuples.length > 0 && rand() < 0.3) tuples.push({ ...tuples[0]!, expires_at: pick(dates) });
      return {
        roles,
        tuples,
        entitlements: maybe(() => some(['seats', 'export', 'api']).map((k) => ({ entitlement_key: k, expires_at: pick(dates), quota: pick([null, 1, 5]), plan: pick([null, 'team']) }))),
        identities: maybe(() => some(['a', 'b', 'c']).map((x) => ({ provider: 'oidc', external_id: x, principal_id: pick(['p-0', 'p-1']), scope_id: pick([null, 'scope-1']) }))),
        connectionKeys: maybe(() => some(['c-1', 'c-2']).map((c) => ({ connection_id: c, provider: 'acme', key_id: pick(['k-1', 'k-2']), public_key: pick(['pk-1', 'pk-2']) }))),
        scopeTuples: maybe(() => some(['p-0', 'p-1']).map((subject) => ({ subject, relation: 'role:member', object: 'scope', expires_at: pick(dates) }))),
      };
    };
    const a = await fresh();
    const b = await fresh(env.SCOPE);
    expect(await tablesOf(env.METERED_SCOPE, a, t)).toEqual(await tablesOf(env.SCOPE, b, t));
    for (let step = 0; step < 30; step++) {
      if (rand() < 0.2) {
        await drift(env.METERED_SCOPE, a, t, step);
        await drift(env.SCOPE, b, t, step);
      }
      const p = snapshot();
      await project(env.METERED_SCOPE, a, t, p);
      await oldProjection(env.SCOPE, b, t, p);
      expect(await tablesOf(env.METERED_SCOPE, a, t), `seed ${seed}, step ${step}`).toEqual(await tablesOf(env.SCOPE, b, t));
    }
  });
});
