/**
 * A real `AuthServerDO` with one registered application, for the suites that ask what ends when a
 * person is shut out: a password reset, a ban. Its people are in its own object, or in partition
 * objects (K-71). `ANN` administers it; `BO` signs up.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect } from 'vitest';
import { CLIENT_REDIRECTS_CONFIG_PREFIX, DELIVER_LOGOUT_KIND, deliverLogoutRequest, oidcCallbackUrl } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import type { AuthServerDO } from '../../src/auth-do.js';
import { partitionName } from '../../src/partition-rpc.js';

export const ORIGIN = 'https://auth-server.test';
const REDIRECT = 'https://app.example.com/callback';
export const LOGOUT_URI = 'https://app.example.com/backchannel-logout';
const PARTITIONS = 2;
export const ANN = { email: 'ann@reset.test', password: 'ann-old-password' };
export const BO = { email: 'bo@reset.test', password: 'bo-only-password' };

export const cookieOf = (res: Response) =>
  (res.headers as unknown as { getSetCookie(): string[] }).getSetCookie().map((c) => c.split(';')[0]!).filter((c) => !c.endsWith('=')).join('; ');
const b64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function issuer(partitioned: boolean) {
  const scope = ulid();
  const stub = env.AUTH.get(env.AUTH.idFromName(scope)) as unknown as DurableObjectStub<AuthServerDO>;
  const tenantId = ulid();
  await stub.provisionInstance({ tenantId, scopeId: scope, slug: 'auth', name: 'Auth' }, [
    ...(partitioned ? [{ key: 'substrat:partitions', value: String(PARTITIONS) }] : []),
    { key: 'ADMIN_EMAIL', value: ANN.email },
    { key: 'ADMIN_PASSWORD', value: ANN.password },
    { key: 'ALLOW_SIGNUP', value: 'true' },
    { key: 'MACHINE_SCOPES', value: 'users:provision' },
  ], ulid());

  const send = (path: string, headers: Record<string, string>, body?: BodyInit) =>
    stub.fetch(new Request(`${ORIGIN}/api/auth${path}`, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'manual', headers: { origin: ORIGIN, ...headers }, body,
    }));
  const post = (path: string, body: unknown, cookie = '') =>
    send(path, { 'content-type': 'application/json', 'sec-fetch-mode': 'cors', cookie }, JSON.stringify(body));
  const signIn = async (who: { email: string; password: string }) => {
    const res = await post('/sign-in/email', who);
    expect(res.status, await res.clone().text()).toBe(200);
    return cookieOf(res);
  };
  const signedIn = async (cookie: string) => (await (await send('/get-session', { cookie })).json()) !== null;

  const register = async (body: Record<string, unknown>): Promise<string> => {
    const registered = await post('/oauth2/register', { client_name: 'App', token_endpoint_auth_method: 'none', ...body });
    expect(registered.status, await registered.clone().text()).toBe(201);
    return ((await registered.json()) as { client_id: string }).client_id;
  };
  /** One application, as a browser and its server see the issuer. */
  const application = (client_id: string, redirect: string) => {
    const token = (form: Record<string, string>) =>
      send('/oauth2/token', { 'content-type': 'application/x-www-form-urlencoded' }, new URLSearchParams({ ...form, client_id }).toString());

    type Tokens = { access_token: string; refresh_token: string; id_token?: string };
    const verifier = 'v'.repeat(64);
    /** Send the browser holding `cookie` through authorize, answering the unspent code. */
    const authorize = async (cookie: string, scope = 'openid offline_access'): Promise<string> => {
      const asked = await send(`/oauth2/authorize?${new URLSearchParams({
        response_type: 'code', client_id, redirect_uri: redirect, scope, state: 'st',
        code_challenge: b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))), code_challenge_method: 'S256',
      })}`, { 'sec-fetch-mode': 'navigate', cookie });
      // Consent is asked once for each person; their next device goes straight back with a code.
      let back = asked.headers.get('location')!;
      if (!back.startsWith(redirect)) {
        const consent = await post('/oauth2/consent', { accept: true, oauth_query: back.split('?')[1] }, cookie);
        back = ((await consent.json()) as { url: string }).url;
      }
      return new URL(back).searchParams.get('code')!;
    };
    const redeem = (code: string) => token({ grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier });
    /** Sign the browser holding `cookie` in to the application, keeping its refresh token. */
    const openApp = async (cookie: string, scope?: string): Promise<Tokens> => {
      const res = await redeem(await authorize(cookie, scope));
      expect(res.status, await res.clone().text()).toBe(200);
      return (await res.json()) as Tokens;
    };
    const refresh = (t: Tokens) => token({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
    return { authorize, redeem, openApp, refresh };
  };
  const { authorize, redeem, openApp, refresh } = application(await register({ redirect_uris: [REDIRECT], backchannel_logout_uri: LOGOUT_URI }), REDIRECT);
  /** An app the platform runs on `hostname`: it registers no logout address, and the platform delivers its hostname. */
  const platformApp = async (hostname: string) => {
    const redirect = oidcCallbackUrl(hostname);
    const clientId = await register({ redirect_uris: [redirect] });
    const appScope = ulid();
    await stub.setInstanceConfig([{ key: CLIENT_REDIRECTS_CONFIG_PREFIX + appScope, value: JSON.stringify({ clientId, hostnames: [hostname] }) }]);
    return { clientId, appScope, ...application(clientId, redirect) };
  };
  /** The logouts the platform's drain is handed, oldest first, taken as it would: read, then settled. */
  const takeLogouts = async () => {
    await stub.listPlatformRequests(tenantId, scope);
    const rows = await runInDurableObject(stub, (_i, state) =>
      state.storage.sql.exec("SELECT id, payload FROM platform_request WHERE kind = ? AND status = 'pending' ORDER BY rowid", DELIVER_LOGOUT_KIND).toArray());
    for (const r of rows) await stub.settlePlatformRequest(tenantId, scope, String(r.id), { status: 'done' });
    return rows.map((r) => deliverLogoutRequest.parse(JSON.parse(String(r.payload))));
  };
  const userinfo = async (t: { access_token: string }) => (await send('/oauth2/userinfo', { authorization: `Bearer ${t.access_token}` })).status;

  /** Run `fn` over the SQLite of every object holding people, one after another. */
  const inPeople = async <T>(fn: (sql: SqlStorage) => T): Promise<T[]> => {
    const stores = partitioned
      ? Array.from({ length: PARTITIONS }, (_, i) => env.AUTH_PARTITION.get(env.AUTH_PARTITION.idFromName(partitionName(stub.id.toString(), PARTITIONS, i))))
      : [stub];
    const answers: T[] = [];
    for (const s of stores) answers.push(await runInDurableObject(s as DurableObjectStub, (_i, state) => fn(state.storage.sql)));
    return answers;
  };
  return { stub, scope, tenantId, send, post, signIn, platformApp, takeLogouts, signedIn, authorize, redeem, openApp, refresh, userinfo, inPeople };
}

export type World = Awaited<ReturnType<typeof issuer>>;
/** One Bulk request, every operation of which has to succeed. */
export type ScimBulk = (operations: unknown[]) => Promise<{ location?: string }[]>;
export type ScimSet = (active: boolean, query?: string) => Promise<Response>;

/** Bo, provisioned over SCIM (it changes only whom it made), with a password to sign in with. */
export async function provisionBo(i: World, admin: string): Promise<{ id: string; scim: ScimSet; bulk: ScimBulk; remove: () => Promise<Response> }> {
  const at = (path: string, headers: Record<string, string>, method: string, body: unknown) =>
    i.stub.fetch(new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }));
  const registered = await at('/__admin/clients', { cookie: admin }, 'POST', { application_type: 'machine', client_name: 'Portal', client_credentials_scopes: ['users:provision'] });
  const { client_id, client_secret } = (await registered.json()) as { client_id: string; client_secret: string };
  const minted = await at('/__oauth-token', {}, 'POST', { grant_type: 'client_credentials', client_id, client_secret, audience: `${ORIGIN}/scim/v2` });
  const bearer = { authorization: `Bearer ${((await minted.json()) as { access_token: string }).access_token}` };
  const created = await at('/scim/v2/Users', bearer, 'POST', {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: 'bo', emails: [{ value: BO.email, primary: true }],
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const set = await i.post('/admin/set-user-password', { userId: id, newPassword: BO.password }, admin);
  // Read, as every answer above: one left open keeps the object from being evicted.
  expect(set.status, await set.text()).toBe(200);
  const scim: ScimSet = (active, query = '') => at(`/scim/v2/Users/${id}${query}`, bearer, 'PATCH', {
    schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', value: { active } }],
  });
  const bulk: ScimBulk = async (Operations) => {
    const res = await at('/scim/v2/Bulk', bearer, 'POST', { schemas: ['urn:ietf:params:scim:api:messages:2.0:BulkRequest'], Operations });
    expect(res.status, await res.clone().text()).toBe(200);
    const answers = ((await res.json()) as { Operations: { status: string; location?: string }[] }).Operations;
    expect(answers.filter((o) => !o.status.startsWith('2'))).toEqual([]);
    return answers;
  };
  const remove = () => at(`/scim/v2/Users/${id}`, bearer, 'DELETE', undefined);
  return { id, scim, bulk, remove };
}

export const SHAPES = [['its own object', false], ['partitions', true]] as const;
