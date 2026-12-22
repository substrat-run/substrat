/**
 * A real `AuthServerDO` with one registered application, for the suites that ask what ends when a
 * person is shut out: a password reset, a ban. Its people are in its own object, or in partition
 * objects (K-71). `ANN` administers it; `BO` signs up.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect } from 'vitest';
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
  await stub.provisionInstance({ tenantId: ulid(), scopeId: scope, slug: 'auth', name: 'Auth' }, [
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

  const registered = await post('/oauth2/register', {
    client_name: 'App', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', backchannel_logout_uri: LOGOUT_URI,
  });
  expect(registered.status, await registered.clone().text()).toBe(201);
  const { client_id } = (await registered.json()) as { client_id: string };
  const token = (form: Record<string, string>) =>
    send('/oauth2/token', { 'content-type': 'application/x-www-form-urlencoded' }, new URLSearchParams({ ...form, client_id }).toString());

  type Tokens = { access_token: string; refresh_token: string };
  const verifier = 'v'.repeat(64);
  /** Send the browser holding `cookie` through authorize, answering the unspent code. */
  const authorize = async (cookie: string, scope = 'openid offline_access'): Promise<string> => {
    const asked = await send(`/oauth2/authorize?${new URLSearchParams({
      response_type: 'code', client_id, redirect_uri: REDIRECT, scope, state: 'st',
      code_challenge: b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))), code_challenge_method: 'S256',
    })}`, { 'sec-fetch-mode': 'navigate', cookie });
    // Consent is asked once for each person; their next device goes straight back with a code.
    let back = asked.headers.get('location')!;
    if (!back.startsWith(REDIRECT)) {
      const consent = await post('/oauth2/consent', { accept: true, oauth_query: back.split('?')[1] }, cookie);
      back = ((await consent.json()) as { url: string }).url;
    }
    return new URL(back).searchParams.get('code')!;
  };
  const redeem = (code: string) => token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier });
  /** Sign the browser holding `cookie` in to the application, keeping its refresh token. */
  const openApp = async (cookie: string, scope?: string): Promise<Tokens> => {
    const res = await redeem(await authorize(cookie, scope));
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as Tokens;
  };
  const refresh = (t: Tokens) => token({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
  const userinfo = async (t: Tokens) => (await send('/oauth2/userinfo', { authorization: `Bearer ${t.access_token}` })).status;

  /** Run `fn` over the SQLite of every object holding people, one after another. */
  const inPeople = async <T>(fn: (sql: SqlStorage) => T): Promise<T[]> => {
    const stores = partitioned
      ? Array.from({ length: PARTITIONS }, (_, i) => env.AUTH_PARTITION.get(env.AUTH_PARTITION.idFromName(partitionName(stub.id.toString(), PARTITIONS, i))))
      : [stub];
    const answers: T[] = [];
    for (const s of stores) answers.push(await runInDurableObject(s as DurableObjectStub, (_i, state) => fn(state.storage.sql)));
    return answers;
  };
  return { stub, send, post, signIn, signedIn, authorize, redeem, openApp, refresh, userinfo, inPeople };
}

export const SHAPES = [['its own object', false], ['partitions', true]] as const;
