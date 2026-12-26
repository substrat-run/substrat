/**
 * Mail in a region that offers none (#4648), on the real `AuthServerDO`. A route that would send a mail
 * refuses in the region's words, and a known address gets the same answer as an unknown one: the refusal
 * comes before the account is looked up, so it says nothing about who has an account.
 */
import { runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ANN, ORIGIN, issuer } from './issuer-world.js';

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
      out.queued = [...state.storage.sql.exec("SELECT count(*) AS n FROM platform_request WHERE payload LIKE '%reset-password%'")][0]!.n;
      return out;
    });
    for (const path of ['/request-password-reset', '/send-verification-email']) {
      const { known, unknown } = asked[path] as { known: { status: number; body: string }; unknown: unknown };
      expect(known.status).toBe(503);
      expect(known.body).toContain('mail');
      expect(unknown).toEqual(known);
    }
    expect(asked.queued).toBe(0);
  });
});
