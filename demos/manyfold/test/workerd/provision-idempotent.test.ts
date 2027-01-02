/**
 * Provisioning a Manyfold site twice leaves exactly the state provisioning it once did
 * (#1653).
 *
 * Manyfold is LISTED, so its installs are other tenants' scopes, and since #1653 the
 * platform reconciles every one of them at every promote — the reconcile follows the
 * version each scope RUNS, and a listed vertical's promote changes that for all of them
 * at once. Its provision hook seats the owner (the first-sign-in window, #925) and records
 * the site in the tenant's own registry (M2). Re-running it must neither re-open a seat
 * that was claimed nor reorder the site switcher.
 *
 * So this compares the WHOLE of what a provision writes — every table in the site's scope
 * database and every table in its tenant's identity directory — after one
 * `/internal/provision`, and again after a second provision (the platform-intent drain's
 * retry) and two `/internal/reconcile`s (the sweep, on two promotes). Row for row.
 */
import { SELF, env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { STORE_LOCAL_META_KEYS, ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { MODULES, permissions } from '../../src/provision.js';

/** The two scope classes the entry exports: a fresh install runs in the supervised one. */
const host = new CloudflareScopeHost({ scope: env.SCOPE, supervisedScope: env.SCOPE_SUPERVISED, permissions });
for (const m of MODULES) host.registerModule(m);

const t = tenantId.parse(ulid());
const site = scopeId.parse(ulid());
const owner = principalId.parse(ulid());

/** Exactly what a dashboard install projects (package.json `substrat.entitlements`). */
const entitlements = (JSON.parse(env.TEST_INSTALL_ENTITLEMENTS) as string[]).map((entitlementKey) => ({
  entitlementKey,
  expiresAt: null,
  quota: null,
  plan: null,
  grantedAt: null,
  grantedBy: null,
}));

function platform(path: string, body: unknown): Promise<Response> {
  return SELF.fetch(`https://manyfold.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': env.PLATFORM_SECRET },
    body: JSON.stringify(body),
  });
}

/** Every row of every table in one Durable Object's SQLite, order-free. */
function tablesOf(stub: DurableObjectStub): Promise<Record<string, string[]>> {
  return runInDurableObject(stub, async (_instance, state) => {
    const names = [
      ...state.storage.sql.exec(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
      ),
    ].map((r) => String(r.name));
    const out: Record<string, string[]> = {};
    for (const name of names) {
      // #1722: the store's own bookkeeping (its load stamp and write revision) moves with every
      // write, an idempotent one included. It is not the scope's data, so it is not compared.
      const rows = [...state.storage.sql.exec(`SELECT * FROM "${name}"`)].filter(
        (r) => name !== '_substrat_meta' || !STORE_LOCAL_META_KEYS.includes(String(r.key)),
      );
      out[name] = rows.map((r) => JSON.stringify(r)).sort();
    }
    return out;
  });
}

/**
 * The same of the site's scope, read through the host's export: a fresh install's rows are in its
 * facet, which the object's own storage does not show.
 */
async function scopeTables(): Promise<Record<string, string[]>> {
  return Object.fromEntries(
    (await host.exportScopeLocal(site)).map(({ name, columns, rows }) => [
      name,
      rows
        .filter((r) => name !== '_substrat_meta' || !STORE_LOCAL_META_KEYS.includes(String(r[columns.indexOf('key')])))
        .map((r) => JSON.stringify(r))
        .sort(),
    ]),
  );
}

/** The whole of what a provision can have written, for this site. */
async function everything() {
  return {
    scope: await scopeTables(),
    identity: await tablesOf(env.AUTH.get(env.AUTH.idFromName(t))),
  };
}

describe('manyfold provision is idempotent (#1653)', () => {
  it('a second provision and two reconciles leave every row exactly as one provision did', async () => {
    const install = { tenantId: t, scopeId: site, owner, slug: 'north-yard', name: 'North Yard', entitlements };
    expect((await platform('/internal/provision', install)).status).toBe(201);
    const once = await everything();

    // The drain's retry, then the sweep reaching the site on two promotes.
    expect((await platform('/internal/provision', install)).status).toBe(201);
    for (let i = 0; i < 2; i++) {
      expect((await platform('/internal/reconcile', { tenantId: t, scopeId: site, entitlements })).status).toBe(200);
    }
    const again = await everything();

    // The comparison is only worth something if the first provision wrote things: the
    // owner's role tuple, the owner seat and its window, and the site in the registry.
    expect(once.scope['_substrat_tuples']!.length).toBeGreaterThan(0);
    expect(once.identity['owner_of_record']).toHaveLength(1);
    expect(once.identity['pending_owner']).toHaveLength(1);
    expect(JSON.stringify(once.identity)).toContain('north-yard');

    expect(again).toEqual(once);
  });

  it("a manager's provision for one person's address (#3202) opens no window, and its retry still reports the seat reserved", async () => {
    const tenant = tenantId.parse(ulid());
    const scope = scopeId.parse(ulid());
    const install = { tenantId: tenant, scopeId: scope, owner, slug: 'south-yard', name: 'South Yard', entitlements, ownerEmail: 'founder@example.com' };
    for (let i = 0; i < 2; i++) {
      const res = await platform('/internal/provision', install);
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ ownerAddressReserved: true });
    }
    const directory = env.AUTH.get(env.AUTH.idFromName(tenant));
    expect(await directory.ownerSeat(scope)).toMatchObject({ state: 'unclaimed', firstSignIn: { open: false } });
    // Inside what a dashboard install's window would be, a stranger's plain sign-in takes nothing.
    expect(await directory.resolvePrincipal(scope, 'sub-stranger')).toBeNull();
  });
});
