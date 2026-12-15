import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { scopeId, tenantId, type ManagedClientEnsure } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { schema } from '../src/auth-schema.generated.js';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import { buildAuth } from '../src/auth.js';
import type { SqlExec } from '../src/introspect.js';
import type { RegisterClientFn } from '../src/preview-clients.js';
import { PreviewClientRefusal } from '../src/preview-clients.js';
import { placesOf, syncPlaceRegistrations } from '../src/places.js';
import { syncClientRedirects } from '../src/client-redirects.js';
import { ensureManagedClient, ensureStudioClient, pauseManagedClient, removeManagedClient, removeStudioClient } from '../src/managed-clients.js';

/**
 * A managed tenant's sign-in client at its manager's team auth-server (#3202, D-72, #3261), on
 * the real Better Auth over better-sqlite3: the registration is the plugin's own
 * `/oauth2/register`, a secret is judged by the plugin's own client authentication (the one the
 * places report runs), and every assertion reads the issuer's own tables.
 */

const ORIGIN = 'http://localhost:8877';
const MANAGER = tenantId.parse(ulid());
const ISSUER_SCOPE = scopeId.parse(ulid());
const ACME = tenantId.parse(ulid());
const ACME_SCOPE = scopeId.parse(ulid());
const BETA = tenantId.parse(ulid());
const BETA_SCOPE = scopeId.parse(ulid());

let db: Database.Database;
let sql: SqlExec;
let register: RegisterClientFn;
let registrations: number;
const transaction = <T>(fn: () => T): T => db.transaction(fn)();

function sqlExecOf(database: Database.Database): SqlExec {
  return {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = database.prepare(query);
      if (!stmt.reader) {
        stmt.run(...(bindings as []));
        return { columnNames: [], toArray: () => [], raw: () => [][Symbol.iterator]() };
      }
      const objects = stmt.all(...(bindings as [])) as Record<string, unknown>[];
      return {
        columnNames: stmt.columns().map((c) => c.name),
        toArray: () => objects,
        raw: () => (stmt.raw(true).all(...(bindings as [])) as unknown[][]).values(),
      };
    },
  };
}

const handler = (req: Request): Promise<Response> =>
  buildAuth({
    database: drizzleAdapter(drizzle(db, { schema }), { provider: 'sqlite', schema }),
    secret: 'test-secret-000000000000000000000000',
    baseURL: ORIGIN,
    trustedOrigins: [ORIGIN],
    transport: new MockEmailTransport(),
    sender: { email: 'no-reply@send.substrat.test', name: 'Substrat Auth' },
    allowSignup: true,
  }).handler(req as never);

/**
 * Does the plugin's own client authentication accept this secret? RFC 7662 introspection runs it
 * exactly as `/oauth2/token` does, which is how the places report authenticates a client
 * (`places-http.ts`, kept out of this node project for its worker types).
 */
async function authenticates(clientId: string, secret: string): Promise<boolean> {
  const res = await handler(
    new Request(`${ORIGIN}/api/auth/oauth2/introspect`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: 'probe', client_id: clientId, client_secret: secret }).toString(),
    }) as never,
  );
  return res.status === 200;
}

const input = (app: string, appTenant: string, hostname: string): ManagedClientEnsure =>
  ({ tenantId: MANAGER, scopeId: ISSUER_SCOPE, appTenantId: appTenant, appScopeId: app, hostname, clientName: 'Acme AB' }) as ManagedClientEnsure;

const ensure = (app = ACME_SCOPE, appTenant = ACME, hostname = 'acme-shop.global.substrat.test', place?: string) =>
  ensureManagedClient(sql, register, { ...input(app, appTenant, hostname), ...(place === undefined ? {} : { place }) }, transaction, Date.now());
const remove = (app = ACME_SCOPE, appTenant = ACME) =>
  transaction(() => removeManagedClient(sql, { tenantId: MANAGER, scopeId: ISSUER_SCOPE, appTenantId: appTenant, appScopeId: app } as never, Date.now()));

const clientIds = () => (db.prepare('SELECT client_id FROM oauth_client ORDER BY client_id').all() as { client_id: string }[]).map((r) => r.client_id);
const clientRow = (clientId: string) =>
  db.prepare('SELECT * FROM oauth_client WHERE client_id = ?').get(clientId) as Record<string, string> | undefined;
const recorded = () => db.prepare('SELECT app_scope_id, app_tenant_id, client_id FROM managed_client ORDER BY app_scope_id').all();
const places = () => db.prepare('SELECT app_scope_id, tenant_id FROM place_app ORDER BY app_scope_id').all();
const members = () => db.prepare('SELECT sub, app_scope_id FROM place_member ORDER BY sub, app_scope_id').all();
const redirectRecords = () => db.prepare('SELECT app_scope_id FROM platform_client_redirects ORDER BY app_scope_id').all();

/** What the drain delivers after an ensure: the place under the managed tenant's own key, and the redirects. */
function deliverPlace(app: string, appTenant: string, clientId: string, hostname: string): void {
  transaction(() => {
    syncPlaceRegistrations(sql, { tenantId: appTenant, registrations: [{ appScopeId: scopeId.parse(app), clientId, hostname, name: 'Acme AB' }] }, Date.now());
    syncClientRedirects(sql, { appScopeId: app, target: { clientId, hostnames: [hostname] } }, Date.now());
  });
}

beforeEach(() => {
  db = new Database(':memory:');
  for (const stmt of SCHEMA_STATEMENTS) db.exec(stmt);
  sql = sqlExecOf(db);
  registrations = 0;
  register = async (body) => {
    registrations++;
    const res = await handler(
      new Request(`${ORIGIN}/api/auth/oauth2/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }) as never,
    );
    expect(res.status).toBe(201);
    return (await res.json()) as { client_id: string; client_secret: string };
  };
});

describe("a managed tenant's sign-in client (#3261)", () => {
  it('registers one sign-in client with the URIs its hostname derives, and a retry reuses it with a new secret', async () => {
    const first = await ensure();
    expect(first).toEqual({ clientId: expect.any(String), clientSecret: expect.any(String), registered: true });
    expect(clientRow(first.clientId)).toMatchObject({
      name: 'Acme AB',
      redirect_uris: JSON.stringify(['https://acme-shop.global.substrat.test/api/auth/callback']),
      post_logout_redirect_uris: JSON.stringify(['https://acme-shop.global.substrat.test/', 'https://acme-shop.global.substrat.test/api/auth/logged-out']),
      token_endpoint_auth_method: 'client_secret_post',
    });
    expect(recorded()).toEqual([{ app_scope_id: ACME_SCOPE, app_tenant_id: ACME, client_id: first.clientId }]);
    expect(await authenticates(first.clientId, first.clientSecret)).toBe(true);

    // The retry of a pass that registered and stopped before its place: the same client, a new
    // secret, and nothing left over from the retry's own registration.
    const retried = await ensure();
    expect(retried).toEqual({ clientId: first.clientId, clientSecret: expect.any(String), registered: false });
    expect(retried.clientSecret).not.toBe(first.clientSecret);
    expect(registrations).toBe(2);
    expect(clientIds()).toEqual([first.clientId]);
    expect(recorded()).toEqual([{ app_scope_id: ACME_SCOPE, app_tenant_id: ACME, client_id: first.clientId }]);
    expect(await authenticates(first.clientId, retried.clientSecret)).toBe(true);
    expect(await authenticates(first.clientId, first.clientSecret)).toBe(false);
  });

  it("removes the ended tenant's client, place, members and redirect record, and nothing of another tenant's", async () => {
    const acme = await ensure();
    const beta = await ensure(BETA_SCOPE, BETA, 'beta-shop.global.substrat.test');
    deliverPlace(ACME_SCOPE, ACME, acme.clientId, 'acme-shop.global.substrat.test');
    deliverPlace(BETA_SCOPE, BETA, beta.clientId, 'beta-shop.global.substrat.test');
    // Ann belongs to both businesses, Ben to Beta only.
    for (const [sub, app] of [['ann', ACME_SCOPE], ['ann', BETA_SCOPE], ['ben', BETA_SCOPE]] as const) {
      db.prepare('INSERT INTO place_member (sub, app_scope_id) VALUES (?, ?)').run(sub, app);
    }

    expect(remove()).toEqual({ removed: acme.clientId, unlisted: true });
    expect(clientIds()).toEqual([beta.clientId]);
    expect(recorded()).toEqual([{ app_scope_id: BETA_SCOPE, app_tenant_id: BETA, client_id: beta.clientId }]);
    expect(places()).toEqual([{ app_scope_id: BETA_SCOPE, tenant_id: BETA }]);
    expect(members()).toEqual([{ sub: 'ann', app_scope_id: BETA_SCOPE }, { sub: 'ben', app_scope_id: BETA_SCOPE }]);
    expect(redirectRecords()).toEqual([{ app_scope_id: BETA_SCOPE }]);
    expect(await authenticates(beta.clientId, beta.clientSecret)).toBe(true);

    // Idempotent: the retry of a removal that landed changes nothing.
    expect(remove()).toEqual({ removed: null, unlisted: false });
    expect(clientIds()).toEqual([beta.clientId]);
  });

  it('unlists an app registered before this protocol, and leaves the client it never recorded', async () => {
    // A client the drain registered by open registration (#3249), so nothing here records it.
    const legacy = await register({
      client_name: 'Acme AB',
      redirect_uris: ['https://acme-shop.global.substrat.test/api/auth/callback'],
      token_endpoint_auth_method: 'client_secret_post',
    });
    deliverPlace(ACME_SCOPE, ACME, legacy.client_id, 'acme-shop.global.substrat.test');
    db.prepare('INSERT INTO place_member (sub, app_scope_id) VALUES (?, ?)').run('ann', ACME_SCOPE);

    expect(remove()).toEqual({ removed: null, unlisted: true });
    expect(places()).toEqual([]);
    expect(members()).toEqual([]);
    expect(redirectRecords()).toEqual([]);
    expect(clientIds()).toEqual([legacy.client_id]);
  });

  it('refuses a call pairing a recorded scope with another tenant, and touches nothing', async () => {
    const acme = await ensure();
    deliverPlace(ACME_SCOPE, ACME, acme.clientId, 'acme-shop.global.substrat.test');

    expect(() => remove(ACME_SCOPE, BETA)).toThrow(PreviewClientRefusal);
    await expect(ensure(ACME_SCOPE, BETA)).rejects.toThrow(PreviewClientRefusal);
    // The refused ensure's own registration is gone; the recorded client, its place and its record stay.
    expect(clientIds()).toEqual([acme.clientId]);
    expect(places()).toEqual([{ app_scope_id: ACME_SCOPE, tenant_id: ACME }]);
    expect(redirectRecords()).toEqual([{ app_scope_id: ACME_SCOPE }]);
    expect(await authenticates(acme.clientId, acme.clientSecret)).toBe(true);
  });
});

describe('a place listed with its client (D-94)', () => {
  const PLUGIN_SCOPE = scopeId.parse(ulid());
  const names = () => db.prepare('SELECT app_scope_id, client_id, hostname, name FROM place_app ORDER BY name').all();

  it("lists the app beside the tenant's other places, and the tenant's next set leaves it listed", async () => {
    const shop = await ensure();
    expect(places()).toEqual([]);
    deliverPlace(ACME_SCOPE, ACME, shop.clientId, 'acme-shop.global.substrat.test');
    const plugin = await ensure(PLUGIN_SCOPE, ACME, 'acme-loyalty.global.substrat.test', 'Loyalty');
    const both = [
      { app_scope_id: ACME_SCOPE, client_id: shop.clientId, hostname: 'acme-shop.global.substrat.test', name: 'Acme AB' },
      { app_scope_id: PLUGIN_SCOPE, client_id: plugin.clientId, hostname: 'acme-loyalty.global.substrat.test', name: 'Loyalty' },
    ];
    expect(names()).toEqual(both);

    deliverPlace(ACME_SCOPE, ACME, shop.clientId, 'acme-shop.global.substrat.test');
    expect(names()).toEqual(both);

    // Again, renamed: the same row and the same client.
    expect((await ensure(PLUGIN_SCOPE, ACME, 'acme-loyalty.global.substrat.test', 'Points')).clientId).toBe(plugin.clientId);
    expect(names().map((r) => (r as { name: string }).name)).toEqual(['Acme AB', 'Points']);
  });

  it('is unlisted by an empty set, the end of its tenant, and by the removal of its client', async () => {
    await ensure(PLUGIN_SCOPE, ACME, 'acme-loyalty.global.substrat.test', 'Loyalty');
    transaction(() => syncPlaceRegistrations(sql, { tenantId: ACME, registrations: [] }, Date.now()));
    expect(places()).toEqual([]);

    await ensure(PLUGIN_SCOPE, ACME, 'acme-loyalty.global.substrat.test', 'Loyalty');
    expect(remove(PLUGIN_SCOPE)).toMatchObject({ unlisted: true });
    expect(places()).toEqual([]);
  });

  it('a call pairing the scope with another tenant lists nothing', async () => {
    await ensure(PLUGIN_SCOPE, ACME, 'acme-loyalty.global.substrat.test', 'Loyalty');
    await expect(ensure(PLUGIN_SCOPE, BETA, 'beta.global.substrat.test', 'Beta')).rejects.toBeInstanceOf(PreviewClientRefusal);
    expect(places()).toEqual([{ app_scope_id: PLUGIN_SCOPE, tenant_id: ACME }]);
  });
});

describe('a client paused while its app is archived (D-94)', () => {
  const pause = (paused: boolean, appTenant = ACME) =>
    transaction(() => pauseManagedClient(sql, { tenantId: MANAGER, scopeId: ISSUER_SCOPE, appTenantId: appTenant, appScopeId: ACME_SCOPE, paused } as never));
  const tokens = () => db.prepare('SELECT client_id FROM oauth_refresh_token ORDER BY client_id').all().map((r) => (r as { client_id: string }).client_id);

  it('signs nobody in, holds no token and is on no list, and comes back with its secret and its place', async () => {
    const acme = await ensure(ACME_SCOPE, ACME, 'acme-shop.global.substrat.test', 'Shop');
    const beta = await ensure(BETA_SCOPE, BETA, 'beta-shop.global.substrat.test', 'Beta');
    db.prepare(`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ('ann', 'Ann', 'ann@shop.test', 1, 1, 1)`).run();
    for (const [c, app] of [[acme, ACME_SCOPE], [beta, BETA_SCOPE]] as const) {
      db.prepare('INSERT INTO place_member (sub, app_scope_id) VALUES (?, ?)').run('ann', app);
      db.prepare(`INSERT INTO oauth_refresh_token (id, token, client_id, user_id, scopes, created_at, expires_at) VALUES (?, ?, ?, 'ann', '[]', 1, 2)`).run(app, app, c.clientId);
    }
    const listed = () => placesOf(sql, 'ann').map((p) => p.name);
    expect(listed()).toEqual(['Beta', 'Shop']);

    expect(pause(true)).toEqual({ clientId: acme.clientId });
    expect(await authenticates(acme.clientId, acme.clientSecret)).toBe(false);
    expect(tokens()).toEqual([beta.clientId]);
    expect(listed()).toEqual(['Beta']);
    expect(await authenticates(beta.clientId, beta.clientSecret)).toBe(true);

    // A repeat of the pause must not take "paused" for what the client was before it.
    pause(true);
    expect(pause(false)).toEqual({ clientId: acme.clientId });
    expect(await authenticates(acme.clientId, acme.clientSecret)).toBe(true);
    expect(listed()).toEqual(['Beta', 'Shop']);
  });

  it('a resume leaves a client an operator had disabled off, and one the platform never paused alone', async () => {
    const acme = await ensure();
    db.prepare('UPDATE oauth_client SET disabled = 1 WHERE client_id = ?').run(acme.clientId);
    pause(false);
    expect(await authenticates(acme.clientId, acme.clientSecret)).toBe(false);
    pause(true);
    pause(false);
    expect(await authenticates(acme.clientId, acme.clientSecret)).toBe(false);
  });

  it('is nothing for an app with no client here, refused under another tenant, and gone with the client', async () => {
    expect(pause(true)).toEqual({ clientId: null });
    await ensure();
    expect(() => pause(true, BETA)).toThrow(PreviewClientRefusal);
    pause(true);
    remove();
    expect(db.prepare('SELECT * FROM managed_client').all()).toEqual([]);
  });
});

describe("the studio's sign-in client for a tenant (D-94)", () => {
  const STUDIO = 'builder.substrat.test';
  const ensureStudio = (appTenant = ACME) =>
    ensureStudioClient(sql, register, { tenantId: MANAGER, scopeId: ISSUER_SCOPE, appTenantId: appTenant, hostname: STUDIO, clientName: 'Substrat studio' } as never, transaction);
  const removeStudio = (appTenant = ACME) =>
    transaction(() => removeStudioClient(sql, { tenantId: MANAGER, scopeId: ISSUER_SCOPE, appTenantId: appTenant } as never));
  const studioRecorded = () => db.prepare('SELECT app_tenant_id, client_id FROM studio_client ORDER BY app_tenant_id').all();

  it("registers one client per tenant with the studio's URIs and no place, and a retry reuses it with a new secret", async () => {
    const first = await ensureStudio();
    expect(first).toEqual({ clientId: expect.any(String), clientSecret: expect.any(String), registered: true });
    expect(clientRow(first.clientId)).toMatchObject({
      name: 'Substrat studio',
      redirect_uris: JSON.stringify([`https://${STUDIO}/api/auth/callback`]),
      token_endpoint_auth_method: 'client_secret_post',
    });
    expect(studioRecorded()).toEqual([{ app_tenant_id: ACME, client_id: first.clientId }]);
    expect(places()).toEqual([]);
    expect(redirectRecords()).toEqual([]);

    const retried = await ensureStudio();
    expect(retried).toEqual({ clientId: first.clientId, clientSecret: expect.any(String), registered: false });
    expect(clientIds()).toEqual([first.clientId]);
    expect(await authenticates(first.clientId, retried.clientSecret)).toBe(true);
    expect(await authenticates(first.clientId, first.clientSecret)).toBe(false);
  });

  it("removes only that tenant's studio client, and neither kind of verb reaches the other kind's client", async () => {
    const app = await ensure();
    const acme = await ensureStudio();
    const beta = await ensureStudio(BETA);

    expect(removeStudio()).toEqual({ removed: acme.clientId });
    expect(studioRecorded()).toEqual([{ app_tenant_id: BETA, client_id: beta.clientId }]);
    expect(clientIds()).toEqual([app.clientId, beta.clientId].sort());
    expect(await authenticates(app.clientId, app.clientSecret)).toBe(true);
    expect(removeStudio()).toEqual({ removed: null });

    // The managed app's removal leaves the studio's client for its tenant where it is.
    const again = await ensureStudio();
    expect(remove()).toMatchObject({ removed: app.clientId });
    expect(studioRecorded()).toEqual([
      { app_tenant_id: ACME, client_id: again.clientId },
      { app_tenant_id: BETA, client_id: beta.clientId },
    ].sort((a, b) => a.app_tenant_id.localeCompare(b.app_tenant_id)));
    expect(await authenticates(again.clientId, again.clientSecret)).toBe(true);
  });
});
