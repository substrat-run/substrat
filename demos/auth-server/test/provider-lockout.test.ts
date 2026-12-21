import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { schema } from '../src/auth-schema.generated.js';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import { buildAuth, type Auth } from '../src/auth.js';
import { createAdminApi } from '../src/admin-api.js';
import { publicBankIdFrom, readBankIdConfig } from '../src/bankid.js';
import { publicProvidersFrom, readProviders } from '../src/providers.js';
import { readSignInPolicy } from '../src/sign-in-policy.js';
import { ensureConsoleClient } from '../src/console-client.js';
import type { SqlExec } from '../src/introspect.js';
import type { SessionSubject } from '../src/do-contract.js';

/**
 * Taking a provider away must not leave an application nobody can sign in to. The refusal sits
 * on the admin API's remove and switch-off doors, over the real provider rows.
 */

const ORIGIN = 'http://localhost:8877';
const ADMIN = { email: 'admin@auth.test', password: 'admin-demo-pass', name: 'Demo Admin' };

let db: Database.Database;
let sql: SqlExec;
let auth: Auth;
let api: ReturnType<typeof createAdminApi>;
let cookie: string;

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

async function adminCookie(): Promise<string> {
  const res = await auth.handler(
    new Request(`${ORIGIN}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: ADMIN.email, password: ADMIN.password }),
    }) as never,
  );
  expect(res.status).toBe(200);
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .filter((pair) => !pair.endsWith('='))
    .join('; ');
}

beforeEach(async () => {
  db = new Database(':memory:');
  for (const stmt of SCHEMA_STATEMENTS) db.exec(stmt);
  sql = sqlExecOf(db);
  ensureConsoleClient(sql);
  auth = buildAuth({
    database: drizzleAdapter(drizzle(db, { schema }), { provider: 'sqlite', schema }),
    secret: 'test-secret-000000000000000000000000',
    baseURL: ORIGIN,
    trustedOrigins: [ORIGIN],
    transport: new MockEmailTransport(),
    sender: { email: 'no-reply@send.substrat.test', name: 'Substrat Auth' },
    allowSignup: true,
    signInPolicyFor: (clientId) => readSignInPolicy(sql, clientId),
  });
  const created = await auth.api.signUpEmail({ body: ADMIN });
  db.prepare("UPDATE user SET role = 'admin', email_verified = 1 WHERE id = ?").run(created.user.id);
  const session = (headers: Headers): Promise<SessionSubject | null> =>
    auth.api.getSession({ headers: headers as never }).then((s) => {
      const u = s?.user as { id: string; email?: string; name?: string; role?: string } | undefined;
      return u ? { sub: u.id, email: u.email ?? null, name: u.name ?? null, role: u.role ?? null } : null;
    });
  api = createAdminApi({
    sql,
    session,
    effectiveCfg: () => ({}),
    auth: () => auth.api as never,
    offeredProviders: () => {
      const bankid = publicBankIdFrom(readBankIdConfig(sql), 'direct');
      return [...publicProvidersFrom(readProviders(sql)), ...(bankid ? [bankid] : [])];
    },
    transaction: (fn) => fn(),
  });
  cookie = await adminCookie();
});

const call = (path: string, method = 'GET', body?: unknown) =>
  api.request(`http://localhost${path}`, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const provider = (id: string, disabled = false) =>
  call(`/providers/${id}`, 'PUT', { clientId: `${id}-id`, clientSecret: 's', allowSignup: true, trustEmail: false, disabled });

/** An application with a policy, by id. */
async function app(name: string, signIn: unknown): Promise<string> {
  const res = await call('/clients', 'POST', {
    client_name: name,
    redirect_uris: ['http://localhost:9999/cb'],
    application_type: 'native',
    metadata: { signIn },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

const refusal = async (res: Response) => {
  expect(res.status).toBe(409);
  return ((await res.json()) as { error: string }).error;
};
const shutOut = async () =>
  ((await (await call('/clients')).json()) as { clients: { client_name: string; no_sign_in_method: boolean }[] }).clients
    .filter((c) => c.no_sign_in_method)
    .map((c) => c.client_name);

describe('taking a sign-in method away', () => {
  beforeEach(async () => {
    expect((await provider('github')).status).toBe(201);
  });

  it.each([
    ['removing', () => call('/providers/github', 'DELETE')],
    ['switching off', () => provider('github', true)],
  ])('refuses %s the only provider an application accepts, naming it', async (_name, take) => {
    await app('Only GitHub', { providers: ['github'], password: false });
    await app('Passwords too', { providers: ['github'] });
    expect(await refusal(await take())).toMatch(/'Only GitHub' without it/);
    expect(publicProvidersFrom(readProviders(sql)).map((p) => p.id)).toEqual(['github']);
  });

  it('refuses a BankID switch-off or removal the same way', async () => {
    sql.exec("INSERT INTO config (key, value) VALUES ('bankid', ?)", JSON.stringify({ environment: 'test', clientCert: 'c', clientKey: 'k', allowSignup: true, disabled: false, updatedAt: 1 }));
    await app('Only BankID', { providers: ['bankid'], password: false });
    expect(await refusal(await call('/bankid', 'PUT', { environment: 'test', allowSignup: true, disabled: true }))).toContain('Only BankID');
    expect(await refusal(await call('/bankid', 'DELETE'))).toContain('Only BankID');
  });

  it('swaps one provider for another: new one on, application given it, old one removed', async () => {
    const id = await app('Swapped', { providers: ['github'], password: false });
    // The wrong order is refused, and changes nothing.
    await refusal(await call('/providers/github', 'DELETE'));
    expect((await provider('google')).status).toBe(201);
    // Google being on is not enough: the application does not accept it yet.
    await refusal(await call('/providers/github', 'DELETE'));
    expect((await call(`/clients/${id}`, 'PATCH', { metadata: { signIn: { providers: ['google'], password: false } } })).status).toBe(200);
    expect((await call('/providers/github', 'DELETE')).status).toBe(200);
    expect(await shutOut()).toEqual([]);
  });

  it('shows an application nobody can sign in to, and lets it block nothing', async () => {
    await app('Already shut out', { providers: ['gone'], password: false });
    expect(await shutOut()).toEqual(['Already shut out']);
    expect((await call('/providers/github', 'DELETE')).status).toBe(200);
  });

  it('does not count an application that is switched off', async () => {
    const id = await app('Off', { providers: ['github'], password: false });
    expect((await call(`/clients/${id}`, 'PATCH', { disabled: true })).status).toBe(200);
    expect((await call('/providers/github', 'DELETE')).status).toBe(200);
  });

  it('counts a domain route as a way in only behind the identifier-first step', async () => {
    const domainRoutes = [{ domains: ['acme.example'], provider: 'github' }];
    await app('Routed', { providers: [], password: false, identifierFirst: true, domainRoutes });
    await app('Never asks', { providers: [], password: false, domainRoutes });
    expect(await shutOut()).toEqual(['Never asks']);
    expect(await refusal(await call('/providers/github', 'DELETE'))).toMatch(/'Routed' without it/);
  });
});
