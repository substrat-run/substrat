/**
 * A completed password reset ends everything the person was signed in with, on the real
 * `AuthServerDO`: every session, and every token an application got for them. On an issuer keeping
 * its people in its own object, and on one keeping them in partition objects (K-71).
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { AuthServerDO } from '../../src/auth-do.js';
import { partitionName } from '../../src/partition-rpc.js';

afterEach(() => { vi.restoreAllMocks(); });

const ORIGIN = 'https://auth-server.test';
const REDIRECT = 'https://app.example.com/callback';
const LOGOUT_URI = 'https://app.example.com/backchannel-logout';
const PARTITIONS = 2;
const ANN = { email: 'ann@reset.test', password: 'ann-old-password' };
const BO = { email: 'bo@reset.test', password: 'bo-only-password' };
const NEW_PASSWORD = 'ann-new-password';

const cookieOf = (res: Response) =>
  (res.headers as unknown as { getSetCookie(): string[] }).getSetCookie().map((c) => c.split(';')[0]!).filter((c) => !c.endsWith('=')).join('; ');
const b64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function issuer(partitioned: boolean) {
  const scope = ulid();
  const stub = env.AUTH.get(env.AUTH.idFromName(scope)) as unknown as DurableObjectStub<AuthServerDO>;
  await stub.provisionInstance({ tenantId: ulid(), scopeId: scope, slug: 'auth', name: 'Auth' }, [
    ...(partitioned ? [{ key: 'substrat:partitions', value: String(PARTITIONS) }] : []),
    { key: 'ADMIN_EMAIL', value: ANN.email },
    { key: 'ADMIN_PASSWORD', value: ANN.password },
    { key: 'ALLOW_SIGNUP', value: 'true' },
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
  /** Sign the browser holding `cookie` in to the application, keeping its refresh token. */
  const openApp = async (cookie: string): Promise<Tokens> => {
    const verifier = 'v'.repeat(64);
    const authorize = await send(`/oauth2/authorize?${new URLSearchParams({
      response_type: 'code', client_id, redirect_uri: REDIRECT, scope: 'openid offline_access', state: 'st',
      code_challenge: b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))), code_challenge_method: 'S256',
    })}`, { 'sec-fetch-mode': 'navigate', cookie });
    // Consent is asked once for each person; their next device goes straight back with a code.
    let back = authorize.headers.get('location')!;
    if (!back.startsWith(REDIRECT)) {
      const consent = await post('/oauth2/consent', { accept: true, oauth_query: back.split('?')[1] }, cookie);
      back = ((await consent.json()) as { url: string }).url;
    }
    const code = new URL(back).searchParams.get('code')!;
    const res = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as Tokens;
  };
  const refresh = (t: Tokens) => token({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
  const userinfo = async (t: Tokens) => (await send('/oauth2/userinfo', { authorization: `Bearer ${t.access_token}` })).status;

  /** The token in the newest reset link the issuer asked to have mailed. */
  const resetToken = async () => {
    expect((await post('/request-password-reset', { email: ANN.email, redirectTo: '/reset-password' })).status).toBe(200);
    const mail = await runInDurableObject(stub, (_i, state) =>
      [...state.storage.sql.exec("SELECT payload FROM platform_request WHERE payload LIKE '%reset-password%' ORDER BY id DESC LIMIT 1")].map((r) => String(r.payload)));
    return /reset-password\/([A-Za-z0-9]+)/.exec(mail[0]!)![1]!;
  };
  const expireResets = async () => {
    const stores = partitioned
      ? Array.from({ length: PARTITIONS }, (_, i) => env.AUTH_PARTITION.get(env.AUTH_PARTITION.idFromName(partitionName(stub.id.toString(), PARTITIONS, i))))
      : [stub];
    for (const s of stores) {
      await runInDurableObject(s as DurableObjectStub, (_i, state) => {
        state.storage.sql.exec("UPDATE verification SET expires_at = 1 WHERE identifier LIKE 'reset-password:%'");
      });
    }
  };
  const reset = (resetTo: { token: string; newPassword: string }) => post('/reset-password', resetTo);
  return { post, signIn, signedIn, openApp, refresh, userinfo, resetToken, expireResets, reset };
}

describe.each([['its own object', false], ['partitions', true]] as const)('a password reset, people in %s', (_where, partitioned) => {
  it('ends every session and token of that person alone, and only once it completes', async () => {
    const app = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 200 }));
    const i = await issuer(partitioned);
    const laptop = await i.signIn(ANN);
    const phone = await i.signIn(ANN);
    let onLaptop = await i.openApp(laptop);
    const onPhone = await i.openApp(phone);
    const signUp = await i.post('/sign-up/email', { ...BO, name: 'Bo' });
    expect(signUp.status).toBe(200);
    const bo = cookieOf(signUp);
    const boApp = await i.openApp(bo);

    // Asked for and not used, expired, unknown, and refused for its new password: nothing ends.
    const expired = await i.resetToken();
    await i.expireResets();
    const live = await i.resetToken();
    for (const [token, newPassword] of [[expired, NEW_PASSWORD], ['no-such-token', NEW_PASSWORD], [live, 'short']] as const) {
      expect((await i.reset({ token, newPassword })).status).toBe(400);
    }
    expect([await i.signedIn(laptop), await i.signedIn(phone)]).toEqual([true, true]);
    expect(await i.userinfo(onPhone)).toBe(200);
    const rotated = await i.refresh(onLaptop);
    expect(rotated.status).toBe(200);
    const spent = onLaptop;
    onLaptop = (await rotated.json()) as typeof onLaptop;
    expect(app).not.toHaveBeenCalled();

    const done = await i.reset({ token: live, newPassword: NEW_PASSWORD });
    expect(done.status, await done.clone().text()).toBe(200);

    expect([await i.signedIn(laptop), await i.signedIn(phone)]).toEqual([false, false]);
    expect([await i.userinfo(onLaptop), await i.userinfo(onPhone)]).toEqual([401, 401]);
    // The spent one too: inside its reuse grace it would be answered with the tokens it was traded for.
    for (const t of [onLaptop, onPhone, spent]) {
      const res = await i.refresh(t);
      expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([400, 'invalid_grant']);
    }
    // The application is told, once for each session.
    await vi.waitFor(() => expect(app.mock.calls.map(([url]) => String(url))).toEqual([LOGOUT_URI, LOGOUT_URI]));

    expect(await i.signedIn(bo)).toBe(true);
    expect(await i.userinfo(boApp)).toBe(200);
    expect((await i.refresh(boApp)).status).toBe(200);

    expect((await i.post('/sign-in/email', ANN)).status).toBe(401);
    const again = await i.openApp(await i.signIn({ ...ANN, password: NEW_PASSWORD }));
    // An old device trying its refused token does not end the new sign-in.
    expect((await i.refresh(onPhone)).status).toBe(400);
    expect((await i.refresh(again)).status).toBe(200);
  });
});
