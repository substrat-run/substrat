import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { readLoginTeams } from '../src/login-teams-read-model.js';

/**
 * K-68 (owner, 2026-12-10): which teams a login is in, published to KV by the routing read model.
 * The oracle is the directory's own answer (`identityMemberships`): whatever a change did, the KV
 * entry must parse to exactly what the directory answers, and be absent where it must not exist.
 */

type Membership = { tenant: { id: string; name: string }; principal: string; scope: { id: string } | null; linkScopeId?: string | null };
interface Directory {
  identityMemberships(
    provider: string,
    externalId: string,
    access: { id: string; actor: string; onBehalfOf: null; at: string; publish?: boolean; linkScope?: boolean },
  ): { topology: string | null; memberships: Membership[] };
  settleRouteReadModel(): Promise<void>;
}

const AT = '2026-12-10T00:00:00.000Z';
const ns = () => env.ROUTES_CONTROL_PLANE;
const stub = () => ns().get(ns().idFromName('control-plane'));
const dir = () => stub() as unknown as Directory;
const read = (provider: string, sub: string, publish = false) =>
  dir().identityMemberships(provider, sub, { id: ulid(), actor: 'staff:test', onBehalfOf: null, at: AT, ...(publish ? { publish } : {}) });
const sql = (run: (sql: SqlStorage) => void) => runInDurableObject(stub(), async (_i, state) => run(state.storage.sql));

/** A pool, a login linked into `teams` tenants (each with one scope it lands in), optionally pinned. */
async function seed(opts: { teams: number; topology?: string; pinned?: boolean }) {
  const provider = `pool-${ulid().toLowerCase()}`;
  const sub = `sub-${ulid().toLowerCase()}`;
  const tenants: string[] = [];
  await sql((s) => {
    s.exec(`INSERT INTO _substrat_identity_pools (provider, topology, created_at) VALUES (?, ?, ?)`, provider, opts.topology ?? 'central', AT);
    for (let i = 0; i < opts.teams; i++) {
      const tenant = ulid();
      const scope = ulid();
      tenants.push(tenant);
      s.exec(`INSERT INTO tenants (tenant_id, slug, name, created_at) VALUES (?, ?, 'Team', ?)`, tenant, `t-${tenant.toLowerCase()}`, AT);
      s.exec(
        `INSERT INTO scopes (scope_id, tenant_id, slug, kind, name, vertical, jurisdiction, created_at)
         VALUES (?, ?, 'main', 'install', 'Main', 'dashboard', ?, ?)`,
        scope, tenant, opts.pinned && i === 0 ? 'eu' : null, AT,
      );
      s.exec(
        `INSERT INTO _substrat_identities (provider, external_id, principal_id, tenant_id, scope_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        provider, sub, ulid(), tenant, scope, AT,
      );
    }
  });
  return { provider, sub, tenants };
}

describe('the teams of a login, in the routing read model (K-68)', () => {
  it('is published only once asked for, follows every change of its inputs, and leaves when the login has no team', async () => {
    const w = await seed({ teams: 2 });
    // Linked, never asked for: nothing is published.
    await dir().settleRouteReadModel();
    expect(await readLoginTeams(env.TEST_ROUTES, w.provider, w.sub)).toBeNull();

    const asked = await read(w.provider, w.sub, true);
    await dir().settleRouteReadModel();
    expect(await readLoginTeams(env.TEST_ROUTES, w.provider, w.sub)).toEqual(asked.memberships);
    expect(asked.memberships).toHaveLength(2);

    // A team renamed, and a third team joined: both reach KV without anyone asking again.
    const third = ulid();
    await sql((s) => {
      s.exec(`UPDATE tenants SET name = 'Renamed' WHERE tenant_id = ?`, w.tenants[0]);
      s.exec(`INSERT INTO tenants (tenant_id, slug, name, created_at) VALUES (?, ?, 'Third', ?)`, third, `t-${third.toLowerCase()}`, AT);
      s.exec(
        `INSERT INTO _substrat_identities (provider, external_id, principal_id, tenant_id, scope_id, created_at) VALUES (?, ?, ?, ?, NULL, ?)`,
        w.provider, w.sub, ulid(), third, AT,
      );
    });
    await dir().settleRouteReadModel();
    const now = await read(w.provider, w.sub);
    expect(now.memberships.map((m) => m.tenant.name).sort()).toEqual(['Renamed', 'Team', 'Third']);
    expect(await readLoginTeams(env.TEST_ROUTES, w.provider, w.sub)).toEqual(now.memberships);

    // Every link gone: the entry is deleted, and the reader asks the directory.
    await sql((s) => s.exec(`DELETE FROM _substrat_identities WHERE provider = ? AND external_id = ?`, w.provider, w.sub));
    await dir().settleRouteReadModel();
    expect(await readLoginTeams(env.TEST_ROUTES, w.provider, w.sub)).toBeNull();
  });

  it('publishes nothing for a login in a team with a pinned scope, or on a pool that is not central', async () => {
    const pinned = await seed({ teams: 2, pinned: true });
    const local = await seed({ teams: 1, topology: 'tenant' });
    expect((await read(pinned.provider, pinned.sub, true)).memberships).toHaveLength(2);
    expect((await read(local.provider, local.sub, true)).memberships).toEqual([]);
    await dir().settleRouteReadModel();
    expect(await readLoginTeams(env.TEST_ROUTES, pinned.provider, pinned.sub)).toBeNull();
    expect(await readLoginTeams(env.TEST_ROUTES, local.provider, local.sub)).toBeNull();

    // A published login whose team pins a scope later leaves KV.
    const w = await seed({ teams: 1 });
    await read(w.provider, w.sub, true);
    await dir().settleRouteReadModel();
    expect(await readLoginTeams(env.TEST_ROUTES, w.provider, w.sub)).not.toBeNull();
    await sql((s) => s.exec(`UPDATE scopes SET jurisdiction = 'eu' WHERE tenant_id = ?`, w.tenants[0]));
    await dir().settleRouteReadModel();
    expect(await readLoginTeams(env.TEST_ROUTES, w.provider, w.sub)).toBeNull();
  });

  it('still answers the read when the login cannot be queued, and the next read asks again', async () => {
    const w = await seed({ teams: 1 });
    // The outbox refuses every insert, as a full object would.
    await sql((s) => s.exec(`CREATE TRIGGER test_outbox_full BEFORE INSERT ON route_read_model_outbox BEGIN SELECT RAISE(ABORT, 'full'); END`));
    expect((await read(w.provider, w.sub, true)).memberships).toHaveLength(1);
    await dir().settleRouteReadModel();
    expect(await readLoginTeams(env.TEST_ROUTES, w.provider, w.sub)).toBeNull();

    await sql((s) => s.exec('DROP TRIGGER test_outbox_full'));
    const asked = await read(w.provider, w.sub, true);
    await dir().settleRouteReadModel();
    expect(await readLoginTeams(env.TEST_ROUTES, w.provider, w.sub)).toEqual(asked.memberships);
  });

  it('names the link\'s own scope only when asked, for a scope this directory holds no row of (#1343 phase 6)', async () => {
    const w = await seed({ teams: 1 });
    const elsewhere = ulid();
    // The dashboard's links name its own scope, which the shared directory holds no row for.
    await sql((s) => s.exec('UPDATE _substrat_identities SET scope_id = ? WHERE provider = ?', elsewhere, w.provider));
    const plain = await read(w.provider, w.sub, true);
    expect(plain.memberships[0]!.scope).toBeNull();
    expect(plain.memberships[0]).not.toHaveProperty('linkScopeId');
    const named = await dir().identityMemberships(w.provider, w.sub, { id: ulid(), actor: 'staff:test', onBehalfOf: null, at: AT, linkScope: true });
    expect(named.memberships[0]).toMatchObject({ scope: null, linkScopeId: elsewhere });
    // The published entry is the read without it.
    await dir().settleRouteReadModel();
    expect(await readLoginTeams(env.TEST_ROUTES, w.provider, w.sub)).toEqual(plain.memberships);
  });
});
