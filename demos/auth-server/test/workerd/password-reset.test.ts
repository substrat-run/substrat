/**
 * A completed password reset ends everything the person was signed in with, on the real
 * `AuthServerDO`: every session, and every token an application got for them. On an issuer keeping
 * its people in its own object, and on one keeping them in partition objects (K-71).
 */
import { runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANN, BO, LOGOUT_URI, SHAPES, cookieOf, issuer } from './issuer-world.js';

afterEach(() => { vi.restoreAllMocks(); });

const NEW_PASSWORD = 'ann-new-password';

async function world(partitioned: boolean) {
  const i = await issuer(partitioned);
  /** The token in the newest reset link the issuer asked to have mailed. */
  const resetToken = async () => {
    expect((await i.post('/request-password-reset', { email: ANN.email, redirectTo: '/reset-password' })).status).toBe(200);
    const mail = await runInDurableObject(i.stub, (_i, state) =>
      [...state.storage.sql.exec("SELECT payload FROM platform_request WHERE payload LIKE '%reset-password%' ORDER BY id DESC LIMIT 1")].map((r) => String(r.payload)));
    return /reset-password\/([A-Za-z0-9]+)/.exec(mail[0]!)![1]!;
  };
  const expireResets = () => i.inPeople((sql) => {
    sql.exec("UPDATE verification SET expires_at = 1 WHERE identifier LIKE 'reset-password:%'");
  });
  const reset = (resetTo: { token: string; newPassword: string }) => i.post('/reset-password', resetTo);
  return { ...i, resetToken, expireResets, reset };
}

describe.each(SHAPES)('a password reset, people in %s', (_where, partitioned) => {
  it('ends every session and token of that person alone, and only once it completes', async () => {
    const app = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 200 }));
    const i = await world(partitioned);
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
