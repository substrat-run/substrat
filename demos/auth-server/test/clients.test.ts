import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { schema } from '../src/auth-schema.generated.js';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import { buildAuth, type Auth } from '../src/auth.js';
import { createAdminApi } from '../src/admin-api.js';
import { localPeople, type People } from '../src/people.js';
import type { SqlExec } from '../src/introspect.js';
import type { SessionSubject } from '../src/do-contract.js';
import { publicProvidersFrom, readProviders } from '../src/providers.js';

/**
 * The relying-party registry behind the dashboard's Applications panel.
 *
 * Almost none of it is ours any more. `oauthProvider` ships create/update/delete/rotate, and
 * `clientPrivileges` in `src/auth.ts` is what makes them administrator-only — so what needs
 * proving is that the GATE holds, that the dashboard's calls match the plugin's shapes, and
 * that the one endpoint still ours (the list) shows what an issuer registry must show:
 * clients another admin registered, and clients that registered themselves with no user at
 * all. The library's own `/oauth2/get-clients` answers "the clients YOU created", which is a
 * different question.
 */

const ORIGIN = 'http://localhost:8877';
const ADMIN = { email: 'admin@auth.test', password: 'admin-demo-pass', name: 'Demo Admin' };
const OTHER_ADMIN = { email: 'other@auth.test', password: 'other-demo-pass', name: 'Other Admin' };
const MEMBER = { email: 'member@auth.test', password: 'member-demo-pass', name: 'Plain Member' };
const RP_REDIRECT = 'http://localhost:9999/cb';

let db: Database.Database;
let sql: SqlExec;
let auth: Auth;
let api: ReturnType<typeof createAdminApi>;
let deps: Parameters<typeof createAdminApi>[0];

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

const call = (path: string, init?: RequestInit): Promise<Response> =>
  auth.handler(new Request(`${ORIGIN}${path}`, init) as never);

async function signInAs(who: { email: string; password: string }): Promise<string> {
  const res = await call('/api/auth/sign-in/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(who),
  });
  expect(res.status).toBe(200);
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .filter((pair) => !pair.endsWith('='))
    .join('; ');
}

/** The plugin's client endpoints, called exactly as `app/src/api.ts` calls them. */
const pluginCall = (path: string, cookie: string, init?: RequestInit): Promise<Response> =>
  call(`/api/auth${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'sec-fetch-mode': 'cors', cookie, ...init?.headers },
  });

/** Our own admin surface (the list + settings). */
const adminCall = (path: string, cookie: string, init?: RequestInit): Promise<Response> =>
  Promise.resolve(
    api.request(`http://localhost${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', cookie, ...init?.headers },
    }),
  );

interface WireClient {
  client_id: string;
  client_name?: string;
  logo_uri?: string;
  redirect_uris: string[];
  disabled?: boolean;
  skip_consent?: boolean;
  enable_end_session?: boolean;
  post_logout_redirect_uris?: string[];
  user_id?: string;
  client_secret_set?: boolean;
  metadata?: Record<string, unknown>;
}

const listClients = async (cookie: string): Promise<WireClient[]> =>
  ((await (await adminCall('/clients', cookie)).json()) as { clients: WireClient[] }).clients;

/**
 * Register through OUR endpoint, which proxies the plugin's `SERVER_ONLY` admin verb — the
 * only way to set `skip_consent`, and the path `app/src/api.ts` takes.
 */
async function register(name: string, cookie: string, extra: Record<string, unknown> = {}) {
  const res = await adminCall('/clients', cookie, {
    method: 'POST',
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [RP_REDIRECT],
      application_type: 'native',
      ...extra,
    }),
  });
  expect(res.status).toBeLessThan(300);
  return (await res.json()) as WireClient & { client_secret?: string };
}

beforeEach(async () => {
  db = new Database(':memory:');
  for (const stmt of SCHEMA_STATEMENTS) db.exec(stmt);
  sql = sqlExecOf(db);
  auth = buildAuth({
    database: drizzleAdapter(drizzle(db, { schema }), { provider: 'sqlite', schema }),
    secret: 'test-secret-000000000000000000000000',
    baseURL: ORIGIN,
    trustedOrigins: [ORIGIN],
    transport: new MockEmailTransport(),
    sender: { email: 'no-reply@send.substrat.test', name: 'Substrat Auth' },
    allowSignup: true,
  });
  for (const who of [ADMIN, OTHER_ADMIN, MEMBER]) {
    const created = await auth.api.signUpEmail({ body: who });
    db.prepare('UPDATE user SET role = ?, email_verified = 1 WHERE id = ?').run(
      who === MEMBER ? 'user' : 'admin',
      created.user.id,
    );
  }
  const session = (headers: Headers): Promise<SessionSubject | null> =>
    auth.api.getSession({ headers: headers as never }).then((s) => {
      const u = s?.user as { id: string; email?: string; name?: string; role?: string } | undefined;
      return u ? { sub: u.id, email: u.email ?? null, name: u.name ?? null, role: u.role ?? null } : null;
    });
  deps = {
    sql,
    session,
    effectiveCfg: () => ({}),
    auth: () => auth.api as never,
    // Only the console's lock-out guard reads this (`src/console-client.ts`), which no
    // case here exercises — so the issuer's own enabled upstreams are the honest answer.
    offeredProviders: () => publicProvidersFrom(readProviders(sql)),
    // No case here imports users, the one caller that needs a real transaction.
    transaction: (fn) => fn(),
  };
  api = createAdminApi(deps);
});

describe('the clientPrivileges gate', () => {
  it('lets an administrator manage clients', async () => {
    const client = await register('Managed', await signInAs(ADMIN));
    expect(client.client_id).toBeTruthy();
  });

  it('refuses a signed-in non-admin every management verb', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Guarded', admin);
    const member = await signInAs(MEMBER);

    // The admin variants are SERVER_ONLY and unreachable over HTTP at all; what a non-admin
    // could try is our proxy in front of them, and the self-service variant beside them.
    const proxied = await adminCall('/clients', member, {
      method: 'POST',
      body: JSON.stringify({ client_name: 'Sneaky', redirect_uris: [RP_REDIRECT] }),
    });
    expect(proxied.status).toBe(403);

    for (const [path, body] of [
      ['/oauth2/create-client', { client_name: 'Sneaky', redirect_uris: [RP_REDIRECT] }],
      ['/oauth2/client/rotate-secret', { client_id: client.client_id }],
    ] as const) {
      const res = await pluginCall(path, member, { method: 'POST', body: JSON.stringify(body) });
      expect(res.status, `${path} admitted a non-admin`).toBeGreaterThanOrEqual(400);
    }
    const update = await adminCall(`/clients/${client.client_id}`, member, {
      method: 'PATCH',
      body: JSON.stringify({ client_name: 'Renamed' }),
    });
    expect(update.status).toBe(403);
    const removal = await adminCall(`/clients/${client.client_id}`, member, { method: 'DELETE' });
    expect(removal.status).toBe(403);

    // Nothing changed, and the client is still there.
    const still = await listClients(admin);
    expect(still.map((c) => c.client_name)).toContain('Guarded');
  });

  it('refuses an anonymous caller the registry list', async () => {
    expect((await adminCall('/clients', '')).status).toBe(401);
  });

  it('refuses a signed-in non-admin the registry list', async () => {
    expect((await adminCall('/clients', await signInAs(MEMBER))).status).toBe(403);
  });

  it('still lets an app register itself with no session at all (RFC 7591)', async () => {
    // `clientPrivileges` is consulted only when a session is present, which is what keeps
    // dynamic registration open while management stays administrator-only.
    const res = await call('/api/auth/oauth2/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [RP_REDIRECT], client_name: 'Self Made', application_type: 'native' }),
    });
    expect(res.status).toBe(201);
  });
});

describe('the registry list', () => {
  it('shows clients this admin did NOT create — including self-registered ones', async () => {
    const admin = await signInAs(ADMIN);
    await register('Mine', admin);
    await register('Someone else’s', await signInAs(OTHER_ADMIN));
    await call('/api/auth/oauth2/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [RP_REDIRECT], client_name: 'Self Made', application_type: 'native' }),
    });

    const listed = await listClients(admin);
    const names = listed.map((c) => c.client_name);
    expect(names).toContain('Mine');
    // The two the library's own `/oauth2/get-clients` would omit — and the exact reason this
    // endpoint exists rather than proxying to it.
    expect(names).toContain('Someone else’s');
    expect(names).toContain('Self Made');

    const mine = (await (await pluginCall('/oauth2/get-clients', admin, { method: 'GET' })).json()) as WireClient[];
    expect(mine.map((c) => c.client_name)).toEqual(['Mine']);

    // A self-registered client has no owner, which is what the panel tags.
    expect(listed.find((c) => c.client_name === 'Self Made')?.user_id).toBeUndefined();
  });

  it('never returns a secret — it could not, since secrets are stored hashed', async () => {
    const admin = await signInAs(ADMIN);
    const created = await register('Secretive', admin);
    expect(created.client_secret).toBeTruthy();

    const listed = (await listClients(admin)).find((c) => c.client_id === created.client_id);
    expect(listed).not.toHaveProperty('client_secret');
    expect(listed?.client_secret_set).toBe(true);
    // What is stored is a hash, not the credential the relying party holds.
    const row = db.prepare('SELECT client_secret FROM oauth_client WHERE client_id = ?').get(created.client_id) as {
      client_secret: string;
    };
    expect(row.client_secret).not.toBe(created.client_secret);
  });

  it('reads redirect URIs and metadata back through the JSON columns', async () => {
    const admin = await signInAs(ADMIN);
    const created = await register('Shaped', admin, {
      redirect_uris: [RP_REDIRECT, 'http://localhost:9999/other'],
      metadata: { theme: 'dark' },
    });
    const listed = (await listClients(admin)).find((c) => c.client_id === created.client_id);
    expect(listed?.redirect_uris).toEqual([RP_REDIRECT, 'http://localhost:9999/other']);
    expect(listed?.metadata).toEqual({ theme: 'dark' });
  });

  /**
   * The two readings of a missing logo, which are NOT the same answer — and the form above this
   * used to send the one that silently means "keep it". An emptied Logo URL field must reach
   * the PATCH as `''`, or a logo becomes unremovable: the box goes blank, the save succeeds,
   * and the consent screen keeps the icon.
   */
  it('clears a logo on an empty string and keeps it when the key is absent', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Logotyped', admin, { logo_uri: 'https://example.test/logo.png' });
    const stored = async () =>
      (await listClients(admin)).find((c) => c.client_id === client.client_id)?.logo_uri;
    expect(await stored()).toBe('https://example.test/logo.png');

    // A patch about something else leaves it alone.
    const unrelated = await adminCall(`/clients/${client.client_id}`, admin, {
      method: 'PATCH',
      body: JSON.stringify({ client_name: 'Still logotyped' }),
    });
    expect(unrelated.status).toBeLessThan(300);
    expect(await stored()).toBe('https://example.test/logo.png');

    const cleared = await adminCall(`/clients/${client.client_id}`, admin, {
      method: 'PATCH',
      body: JSON.stringify({ logo_uri: '' }),
    });
    expect(cleared.status).toBeLessThan(300);
    expect(await stored()).toBeUndefined();
  });
});

/** Who gets the plugin's own logout token: a client it does not run inside the platform (#4964). */
describe('the back-channel logout address', () => {
  const ADDRESS = 'https://app.example.com/api/auth/backchannel-logout';
  const addressOf = async (id: string, admin: string) =>
    ((await listClients(admin)).find((c) => c.client_id === id) as { backchannel_logout_uri?: string } | undefined)?.backchannel_logout_uri;

  it('is set at registration or by an edit, and cleared by null', async () => {
    const admin = await signInAs(ADMIN);
    const born = await register('Told from the start', admin, { backchannel_logout_uri: ADDRESS });
    expect(await addressOf(born.client_id, admin)).toBe(ADDRESS);
    const client = await register('Told later', admin);
    const patch = (backchannel_logout_uri: string | null) =>
      adminCall(`/clients/${client.client_id}`, admin, { method: 'PATCH', body: JSON.stringify({ backchannel_logout_uri }) });
    expect((await patch(ADDRESS)).status).toBe(200);
    expect(await addressOf(client.client_id, admin)).toBe(ADDRESS);
    expect((await patch(null)).status).toBe(200);
    expect(await addressOf(client.client_id, admin)).toBeUndefined();
  });

  it('is refused on an edit where the plugin refuses it at registration', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Misdirected', admin);
    const withPassword = new URL(ADDRESS);
    withPassword.username = 'ann';
    withPassword.password = 'not-to-be-echoed';
    const body = (backchannel_logout_uri: string) => ({ backchannel_logout_uri });
    for (const bad of [
      'not a url',
      'http://app.example.com/logout',
      `${ADDRESS}#part`,
      withPassword.href,
      'https://127.0.0.1/logout',
      'https://[::1]/logout',
      'https://169.254.169.254/logout',
      'https://localhost/logout',
      'https://issuer.internal/logout',
    ]) {
      const edited = await adminCall(`/clients/${client.client_id}`, admin, { method: 'PATCH', body: JSON.stringify(body(bad)) });
      expect(edited.status, bad).toBe(400);
      expect(await edited.text(), bad).not.toContain('not-to-be-echoed');
      const created = await adminCall('/clients', admin, {
        method: 'POST',
        body: JSON.stringify({ client_name: 'Refused', redirect_uris: [RP_REDIRECT], ...body(bad) }),
      });
      expect(created.status, bad).toBe(400);
    }
    expect(await addressOf(client.client_id, admin)).toBeUndefined();
  });
});

describe('what the dashboard does to a client', () => {
  it('disables it, and the issuer stops answering for it', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Switchable', admin);

    const off = await adminCall(`/clients/${client.client_id}`, admin, {
      method: 'PATCH',
      body: JSON.stringify({ disabled: true }),
    });
    expect(off.status).toBeLessThan(300);
    expect((await listClients(admin)).find((c) => c.client_id === client.client_id)?.disabled).toBe(true);

    const authorize = await call(
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: RP_REDIRECT,
        scope: 'openid',
        state: 'st-off',
        code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
        code_challenge_method: 'S256',
      })}`,
      { headers: { 'sec-fetch-mode': 'navigate', cookie: admin } },
    );
    // Refused at authorize — the toggle is enforcement, not decoration.
    expect(authorize.status).toBe(302);
    expect(authorize.headers.get('location') ?? '').toMatch(/error=/);
  });

  it('does not turn on one the platform turned off with its archived app, and still edits the rest of it (D-94)', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Archived', admin);
    db.prepare("INSERT INTO managed_client (app_scope_id, app_tenant_id, client_id, paused_disabled_before) VALUES ('app-scope', 'app-tenant', ?, 0)").run(client.client_id);
    const patch = (body: object) => adminCall(`/clients/${client.client_id}`, admin, { method: 'PATCH', body: JSON.stringify(body) });

    const refused = await patch({ disabled: false });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain('restoring the app');
    expect((await patch({ client_name: 'Archived shop' })).status).toBeLessThan(300);
  });

  it('does not turn on an app\'s machine client the platform turned off with its suspended app (#3134)', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Suspended', admin);
    db.prepare("INSERT INTO app_machine_client (app_scope_id, client_id, paused_disabled_before) VALUES ('app-scope', ?, 0)").run(client.client_id);
    const refused = await adminCall(`/clients/${client.client_id}`, admin, { method: 'PATCH', body: JSON.stringify({ disabled: false }) });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain('resuming the app');
  });

  it('rotates the secret through the plugin, which is the only thing that touches one', async () => {
    // Rotation stays the library's: it mints and HASHES the secret with whatever
    // `storeClientSecret` says, and reimplementing that here is exactly the coupling this
    // migration removed. The plugin scopes it to the client's registrant — so this drives it
    // as a self-service registration, which is what the dashboard's Rotate button does when
    // the current administrator owns the client.
    const admin = await signInAs(ADMIN);
    const created = await pluginCall('/oauth2/create-client', admin, {
      method: 'POST',
      body: JSON.stringify({
        client_name: 'Rotating',
        redirect_uris: [RP_REDIRECT],
        application_type: 'native',
        token_endpoint_auth_method: 'client_secret_post',
      }),
    });
    const client = (await created.json()) as WireClient & { client_secret?: string };
    const before = (
      db.prepare('SELECT client_secret FROM oauth_client WHERE client_id = ?').get(client.client_id) as {
        client_secret: string;
      }
    ).client_secret;

    const rotated = await pluginCall('/oauth2/client/rotate-secret', admin, {
      method: 'POST',
      body: JSON.stringify({ client_id: client.client_id }),
    });
    expect(rotated.status).toBeLessThan(300);
    const next = (await rotated.json()) as { client_secret?: string };
    expect(next.client_secret).toBeTruthy();
    expect(next.client_secret).not.toBe(client.client_secret);

    // The stored value changed too — the rotation reached the database, not just the
    // response — and it is a hash of neither secret as sent.
    const after = (
      db.prepare('SELECT client_secret FROM oauth_client WHERE client_id = ?').get(client.client_id) as {
        client_secret: string;
      }
    ).client_secret;
    expect(after).not.toBe(before);
    expect(after).not.toBe(next.client_secret);
  });

  it('removes it, and its rows go with it', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Doomed', admin);
    db.prepare(
      `INSERT INTO oauth_consent (id, client_id, user_id, scopes, created_at, updated_at)
       VALUES ('c1', ?, (SELECT id FROM user WHERE email = ?), '["openid"]', 0, 0)`,
    ).run(client.client_id, ADMIN.email);

    const res = await adminCall(`/clients/${client.client_id}`, admin, { method: 'DELETE' });
    expect(res.status).toBeLessThan(300);
    expect((await listClients(admin)).map((c) => c.client_id)).not.toContain(client.client_id);
    // `oauth_consent.client_id` references the client WITHOUT `ON DELETE CASCADE` — only
    // `oauth_client_resource` has one. So a client with a standing consent could not be
    // deleted at all until the dependents went first, and this row is why that is asserted
    // rather than assumed: the failure was a raw "FOREIGN KEY constraint failed".
    expect(db.prepare('SELECT count(*) AS c FROM oauth_consent').get()).toEqual({ c: 0 });
  });

  /**
   * On a partitioned issuer the forget is one call per partition (K-71), and one can throw. It
   * runs before the issuer's own delete, so the client is still here to be found again: a retry
   * reaches the forget, where deleting first would answer 404 and leave that partition's tokens.
   */
  it('keeps the client when forgetting it where its people are fails, so a retry forgets and removes it', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Retried', admin);
    const local = localPeople(sql);
    const forgot: string[] = [];
    let failures = 1;
    const people: People = {
      ...local,
      everywhere: async (op, ...args) => {
        if (failures-- > 0) throw new Error('a partition was reset');
        forgot.push(String(args[0]));
        return local.everywhere(op, ...args);
      },
    };
    const flaky = createAdminApi({ ...deps, people });
    const remove = () =>
      flaky.request(`http://localhost/clients/${client.client_id}`, { method: 'DELETE', headers: { cookie: admin } });

    expect((await remove()).ok).toBe(false);
    expect((await listClients(admin)).map((c) => c.client_id)).toContain(client.client_id);
    expect((await remove()).status).toBeLessThan(300);
    expect(forgot).toEqual([client.client_id]);
    expect((await listClients(admin)).map((c) => c.client_id)).not.toContain(client.client_id);
  });

  it('registers a first-party client that skips the consent screen', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Trusted First Party', admin, { skip_consent: true });
    expect((await listClients(admin)).find((c) => c.client_id === client.client_id)?.skip_consent).toBe(true);

    const authorize = await call(
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: RP_REDIRECT,
        scope: 'openid',
        state: 'st-skip',
        code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
        code_challenge_method: 'S256',
      })}`,
      { headers: { 'sec-fetch-mode': 'navigate', cookie: admin } },
    );
    // Straight to the relying party's callback with a code — no consent screen in between.
    // Under the 1.6 plugin this was reachable ONLY from `trustedClients` in source; it is now
    // a column, which is why the dashboard can offer it.
    expect(authorize.headers.get('location') ?? '').toContain(`${RP_REDIRECT}?code=`);
  });
});

/**
 * RP-initiated logout (OpenID Connect RP-Initiated Logout 1.0), which the plugin gates on TWO
 * client columns neither the registration form nor our PATCH used to write:
 *
 *  - `enable_end_session` has **no default**. A client registered without it is refused with
 *    "The client is not allowed to initiate logout" — every client this issuer had, until the
 *    Applications panel grew the checkbox.
 *  - `post_logout_redirect_uris` is a **separate list** from `redirect_uris`. A callback
 *    registered for sign-IN buys nothing at sign-OUT, and the mismatch does not fail loudly:
 *    the person is signed out and simply left here.
 *
 * Both are asserted against the real endpoint rather than the column, because a column that
 * round-trips through the panel while the issuer still says no is the bug this fixes.
 */
describe('RP-initiated logout', () => {
  const POST_LOGOUT = 'http://localhost:9999/signed-out';

  /** A protocol call — no `accept: text/html`, so refusals arrive as JSON rather than a page. */
  const endSession = (params: Record<string, string>, cookie: string, headers: Record<string, string> = {}) =>
    call(`/api/auth/oauth2/end-session?${new URLSearchParams(params)}`, { headers: { cookie, ...headers } });

  const sessionExists = async (cookie: string): Promise<boolean> =>
    Boolean(await auth.api.getSession({ headers: new Headers({ cookie }) as never }));

  it.each([
    ['no client_id', {}],
    ['a hint it cannot resolve', { id_token_hint: 'junk' }],
  ])('leaves the confirmation page up for a logout naming %s, because no client was judged', async (_name, params) => {
    const admin = await signInAs(ADMIN);
    const page = await endSession(params, admin, { 'sec-fetch-mode': 'navigate' });
    expect(await page.text()).toContain('data-oidc-logout-confirmation');
    expect(await sessionExists(admin)).toBe(true);
  });

  it('refuses a client that was never allowed to end a session', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Quiet', admin);

    const res = await endSession(
      { client_id: client.client_id, post_logout_redirect_uri: POST_LOGOUT },
      admin,
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({
      error: 'invalid_client',
      error_description: 'The client is not allowed to initiate logout',
    });
    // Refused BEFORE anything was ended — the session is untouched.
    expect(await sessionExists(admin)).toBe(true);
  });

  it('signs someone out and returns them to a registered post-logout URI', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Chatty', admin);

    const patched = await adminCall(`/clients/${client.client_id}`, admin, {
      method: 'PATCH',
      body: JSON.stringify({ enable_end_session: true, post_logout_redirect_uris: [POST_LOGOUT] }),
    });
    expect(patched.status).toBeLessThan(300);
    const listed = (await listClients(admin)).find((c) => c.client_id === client.client_id);
    expect(listed?.enable_end_session).toBe(true);
    expect(listed?.post_logout_redirect_uris).toEqual([POST_LOGOUT]);

    // With no `id_token_hint` the plugin would ask the person first; the issuer answers its
    // own confirmation (`withoutLogoutConfirmation`), so a browser goes straight back.
    const res = await endSession(
      { client_id: client.client_id, post_logout_redirect_uri: POST_LOGOUT },
      admin,
      { 'sec-fetch-mode': 'navigate' },
    );
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(POST_LOGOUT);
    expect(await sessionExists(admin)).toBe(false);
  });

  it.each([
    ['a link naming no client, which the client gate never judges', (_clientId: string, cookie: string) =>
      call('/api/auth/oauth2/end-session', { headers: { 'sec-fetch-mode': 'navigate', accept: 'text/html', cookie } })],
    // A cross-site form carries no Lax session cookie, so answering it would report a sign-out
    // that ended nothing. `cookie` is left off for that reason.
    ['a form post from another site', (clientId: string) =>
      call('/api/auth/oauth2/end-session', {
        method: 'POST',
        headers: { 'sec-fetch-mode': 'navigate', accept: 'text/html', 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, post_logout_redirect_uri: POST_LOGOUT }).toString(),
      })],
  ])('keeps the confirmation page for %s', async (_name, send) => {
    const admin = await signInAs(ADMIN);
    const client = await register('Form RP', admin, { enable_end_session: true, post_logout_redirect_uris: [POST_LOGOUT] });
    const res = await send(client.client_id, admin);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('data-oidc-logout-confirmation');
    expect(await sessionExists(admin)).toBe(true);
  });

  it('ends the session but ignores a post-logout URI that is not registered', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Half Configured', admin, { redirect_uris: [RP_REDIRECT] });
    // Allowed to end a session, with NOTHING in `post_logout_redirect_uris` — the shape an
    // operator lands in by registering the sign-in callback and assuming it counts twice.
    await adminCall(`/clients/${client.client_id}`, admin, {
      method: 'PATCH',
      body: JSON.stringify({ enable_end_session: true }),
    });

    const done = await endSession(
      { client_id: client.client_id, post_logout_redirect_uri: RP_REDIRECT },
      admin,
      { accept: 'text/html' },
    );
    // Signed out — and told, on the issuer's own page, that the redirect was refused. The
    // sign-in callback registered above bought nothing here.
    expect(done.status).toBe(200);
    expect(await done.text()).toContain('was not registered');
    expect(await sessionExists(admin)).toBe(false);
  });

  it('carries both columns through registration, not only through an edit', async () => {
    // The console's Register button proxies the plugin's own create verb, which takes both
    // fields — so a client can arrive able to sign people out rather than needing an edit
    // straight afterwards.
    const admin = await signInAs(ADMIN);
    const client = await register('Born Ready', admin, {
      enable_end_session: true,
      post_logout_redirect_uris: [POST_LOGOUT],
    });
    const listed = (await listClients(admin)).find((c) => c.client_id === client.client_id);
    expect(listed?.enable_end_session).toBe(true);
    expect(listed?.post_logout_redirect_uris).toEqual([POST_LOGOUT]);

    const res = await endSession(
      { client_id: client.client_id, post_logout_redirect_uri: POST_LOGOUT },
      admin,
    );
    // Past the client gate now — what stops it is the missing confirmation, not the client.
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error_description: 'User confirmation is required to complete logout',
    });
  });

  it('refuses a post-logout URI the plugin would have refused at registration', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Insecure', admin);
    const res = await adminCall(`/clients/${client.client_id}`, admin, {
      method: 'PATCH',
      body: JSON.stringify({
        application_type: 'web',
        post_logout_redirect_uris: ['http://example.test/signed-out'],
      }),
    });
    expect(res.status).toBe(400);
  });

  /**
   * The type is half of the rule, so moving it re-judges the URIs already stored. A patch
   * carrying nothing but `application_type` is the shape that used to slip through: `http:`
   * on a non-loopback host is ours to allow for a `native` client and refused for a `web`
   * one, and once the URIs were in the row nothing was ever going to ask about them again.
   */
  it('refuses an application type the stored URIs would fail under', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Going Web', admin, { enable_end_session: true });
    const patch = (body: Record<string, unknown>) =>
      adminCall(`/clients/${client.client_id}`, admin, { method: 'PATCH', body: JSON.stringify(body) });
    const storedType = () =>
      (
        db.prepare('SELECT application_type FROM oauth_client WHERE client_id = ?').get(client.client_id) as {
          application_type: string;
        }
      ).application_type;

    // Legal for the type it has — the plugin's registration is stricter, but this is an edit
    // of a native client and `http:` is what a native callback may be here.
    const native = await patch({
      redirect_uris: ['http://phone.test/cb'],
      post_logout_redirect_uris: ['http://phone.test/signed-out'],
    });
    expect(native.status).toBe(200);

    // Nothing but the type in the body, and it is refused by the URIs already stored.
    const refused = await patch({ application_type: 'web' });
    expect(refused.status).toBe(400);
    expect(storedType()).toBe('native');

    // Each list on its own, so neither check is standing in for the other: replacing the
    // post-logout list leaves the stored sign-in callbacks to refuse it, and replacing the
    // sign-in callbacks leaves the post-logout list — which is its own list, and is handed
    // to a browser for the same reason.
    const logoutFixed = await patch({
      application_type: 'web',
      post_logout_redirect_uris: ['https://phone.test/signed-out'],
    });
    expect(logoutFixed.status).toBe(400);
    expect(storedType()).toBe('native');

    const callbacksFixed = await patch({ application_type: 'web', redirect_uris: ['https://phone.test/cb'] });
    expect(callbacksFixed.status).toBe(400);
    expect(storedType()).toBe('native');

    // Both lists moved with the type, and the edit lands.
    const accepted = await patch({
      application_type: 'web',
      redirect_uris: ['https://phone.test/cb'],
      post_logout_redirect_uris: ['https://phone.test/signed-out'],
    });
    expect(accepted.status).toBe(200);
    expect(storedType()).toBe('web');
  });

  /**
   * The re-check is the type's, not a tax on every edit: an edit that names no application
   * type must not start refusing over URIs it was never asked about. The row here is the one
   * that makes that visible — stored URIs its own type would reject, which is what a row
   * written before the rule looks like.
   */
  it('leaves the stored URIs alone when the patch names no application type', async () => {
    const admin = await signInAs(ADMIN);
    const client = await register('Grandfathered', admin);
    const res = await adminCall(`/clients/${client.client_id}`, admin, {
      method: 'PATCH',
      body: JSON.stringify({ redirect_uris: ['http://phone.test/cb'] }),
    });
    expect(res.status).toBe(200);
    // Straight to the column: an http: callback on a `web` client is a state this endpoint
    // refuses to write, and the point is that an edit meets one it did not create.
    db.prepare("UPDATE oauth_client SET application_type = 'web' WHERE client_id = ?").run(client.client_id);

    const renamed = await adminCall(`/clients/${client.client_id}`, admin, {
      method: 'PATCH',
      body: JSON.stringify({ client_name: 'Renamed Anyway' }),
    });
    expect(renamed.status).toBe(200);
    expect(((await renamed.json()) as WireClient).client_name).toBe('Renamed Anyway');
  });
});
