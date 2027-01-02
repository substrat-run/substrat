/**
 * Mail in a region that offers none (#4648), on the real `AuthServerDO`. A route that would send a mail
 * refuses in the region's words, and a known address gets the same answer as an unknown one: the refusal
 * comes before the account is looked up, so it says nothing about who has an account.
 */
import { runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { ANN, ORIGIN, cookieOf, issuer } from './issuer-world.js';

const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}/api/auth${path}`, {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', 'sec-fetch-mode': 'cors' }, body: JSON.stringify(body),
  });
const answer = async (res: Response) => ({ status: res.status, body: await res.text(), headers: [...res.headers].filter(([k]) => !['date', 'set-cookie'].includes(k)).sort() });

describe('mail in a region that offers none', () => {
  it('refuses a reset or verification mail the same for a known and an unknown address, and queues nothing', async () => {
    const i = await issuer(false);
    const asked = await runInDurableObject(i.stub, async (object, state) => {
      (object as unknown as { env: Record<string, unknown> }).env = { ...(object as unknown as { env: object }).env, SUBSTRAT_REGION_UNAVAILABLE: 'ai,files,mail,telemetry' };
      const out: Record<string, unknown> = {};
      for (const path of ['/request-password-reset', '/send-verification-email']) {
        const known = await answer(await object.fetch(post(path, { email: ANN.email, redirectTo: '/reset-password' })));
        const unknown = await answer(await object.fetch(post(path, { email: 'nobody@reset.test', redirectTo: '/reset-password' })));
        out[path] = { known, unknown };
      }
      // The server's own routes that send (BankID's is mounted only where BankID is configured, and is in the same set): refused before any lookup, cooldown or write, the same for a known and an unknown address.
      for (const path of ['/github-email/send', '/invitation/create']) {
        const known = await answer(await object.fetch(post(path, { email: ANN.email, token: 'x'.repeat(64) })));
        const unknown = await answer(await object.fetch(post(path, { email: 'nobody@reset.test', token: 'x'.repeat(64) })));
        out[path] = { known, unknown };
      }
      out.queued = [...state.storage.sql.exec("SELECT count(*) AS n FROM platform_request WHERE payload LIKE '%reset-password%'")][0]!.n;
      return out;
    });
    for (const path of ['/request-password-reset', '/send-verification-email', '/github-email/send', '/invitation/create']) {
      const { known, unknown } = asked[path] as { known: { status: number; body: string }; unknown: unknown };
      expect(known.status, path).toBe(503);
      expect(known.body).toContain('mail');
      expect(unknown).toEqual(known);
    }
    expect(asked.queued).toBe(0);
  });

  it('still sends where the issuer has its own mail provider enabled: a known and an unknown address get the same answer', async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push(url);
      return url.includes('/oauth2/v2.0/token')
        ? Response.json({ access_token: 'TOKEN', expires_in: 3600 })
        : new Response(null, { status: 202 });
    });
    const i = await issuer(false);
    const asked = await runInDurableObject(i.stub, async (object, state) => {
      (object as unknown as { env: Record<string, unknown> }).env = { ...(object as unknown as { env: object }).env, SUBSTRAT_REGION_UNAVAILABLE: 'ai,files,mail,telemetry' };
      state.storage.sql.exec('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)', 'email-provider', JSON.stringify({
        provider: 'microsoft365', enabled: true, updatedAt: 1,
        credential: { tenantId: 'tenant-1', clientId: 'client-1', senders: 'no-reply@reset.test', signInWith: 'client-secret', clientSecret: 'S3CRET' },
      }));
      const known = await answer(await object.fetch(post('/request-password-reset', { email: ANN.email, redirectTo: '/reset-password' })));
      const unknown = await answer(await object.fetch(post('/request-password-reset', { email: 'nobody@reset.test', redirectTo: '/reset-password' })));
      return { known, unknown };
    });
    expect(asked.known.status).toBe(200);
    expect(asked.unknown).toEqual(asked.known);
    await vi.waitFor(() => expect(calls.some((u) => u.endsWith('/sendMail'))).toBe(true));
  });

  it('a failed send never changes the answer: an unverified account and an unknown address get the same one, from every route that sends', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('unreachable'); });
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const i = await issuer(false);
    const signUp = await i.post('/sign-up/email', { email: 'new@reset.test', password: 'a-long-password-1', name: 'New' });
    expect(signUp.status, await signUp.clone().text()).toBe(200);
    const out = await runInDurableObject(i.stub, async (object, state) => {
      (object as unknown as { env: Record<string, unknown> }).env = { ...(object as unknown as { env: object }).env, SUBSTRAT_REGION_UNAVAILABLE: 'ai,files,mail,telemetry' };
      state.storage.sql.exec('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)', 'email-provider', JSON.stringify({
        provider: 'microsoft365', enabled: true, updatedAt: 1,
        credential: { tenantId: 'tenant-1', clientId: 'client-1', senders: 'no-reply@reset.test', signInWith: 'client-secret', clientSecret: 'S3CRET' },
      }));
      const both = async (path: string) => ({
        account: await answer(await object.fetch(post(path, { email: 'new@reset.test', redirectTo: '/' }))),
        unknown: await answer(await object.fetch(post(path, { email: 'nobody@reset.test', redirectTo: '/' }))),
      });
      return { verification: await both('/send-verification-email'), reset: await both('/request-password-reset') };
    });
    for (const [route, { account, unknown }] of Object.entries(out)) {
      expect(account.status, route).toBe(200);
      expect(unknown, route).toEqual(account);
    }
    // A verification mail that failed without showing in the answer is still told to the operator, with its reason and no address.
    const lines = warned.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('verification mail not sent'));
    expect(lines.length).toBeGreaterThanOrEqual(1);
    expect(lines.join('\n')).not.toContain('reset.test');
  });
  it('a signed-in person resending to their own address is told when the send fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('unreachable'); });
    const i = await issuer(false);
    const signUp = await i.post('/sign-up/email', { email: 'own@reset.test', password: 'a-long-password-1', name: 'Own' });
    expect(signUp.status, await signUp.clone().text()).toBe(200);
    const cookie = cookieOf(signUp);
    const out = await runInDurableObject(i.stub, async (object, state) => {
      (object as unknown as { env: Record<string, unknown> }).env = { ...(object as unknown as { env: object }).env, SUBSTRAT_REGION_UNAVAILABLE: 'ai,files,mail,telemetry' };
      state.storage.sql.exec('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)', 'email-provider', JSON.stringify({
        provider: 'microsoft365', enabled: true, updatedAt: 1,
        credential: { tenantId: 'tenant-1', clientId: 'client-1', senders: 'no-reply@reset.test', signInWith: 'client-secret', clientSecret: 'S3CRET' },
      }));
      const resend = (headers: Record<string, string>) => object.fetch(new Request(`${ORIGIN}/api/auth/send-verification-email`, {
        method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', 'sec-fetch-mode': 'cors', ...headers }, body: JSON.stringify({ email: 'own@reset.test', callbackURL: '/' }),
      }));
      return { signedIn: (await resend({ cookie })).status, anonymous: (await resend({})).status };
    });
    // The anonymous request gets the same answer an unknown address would (200); the signed-in one is told the send failed.
    expect(out.anonymous).toBe(200);
    expect(out.signedIn).toBeGreaterThanOrEqual(400);
  });
});
