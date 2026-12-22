/**
 * Every way a session ends at the issuer, and what the apps the platform runs are told of it, on the
 * real `AuthServerDO`: with its people in its own object, and in partition objects (K-71). The apps
 * are registered and recorded as the platform does it, and the requests are read from the journal the
 * platform's drain reads.
 */
import { runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalJWKSet, decodeJwt, jwtVerify, type JSONWebKeySet } from 'jose';
import { DELIVER_LOGOUT_WINDOW_MS, PLATFORM_REQUEST_HEADER } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { verifyLogoutToken } from '@substrat-run/oidc-rp';
import { MAX_PENDING_LOGOUTS_PER_APP } from '../../src/app-logouts.js';
import { ANN, BO, LOGOUT_URI, ORIGIN, SHAPES, cookieOf, issuer, provisionBo } from './issuer-world.js';

let posted: string[];
beforeEach(() => {
  posted = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => { posted.push(String(input)); return new Response(null, { status: 200 }); });
});
afterEach(() => { vi.restoreAllMocks(); });

const sidOf = (t: { id_token?: string }) => String(decodeJwt(t.id_token!).sid);
const CY = { email: 'cy@reset.test', password: 'cy-only-password' };

async function world(partitioned: boolean) {
  const i = await issuer(partitioned);
  const admin = await i.signIn(ANN);
  const desk = await i.platformApp('desk.example.com');
  const shop = await i.platformApp('shop.example.com');
  const signUp = async (who: { email: string; password: string }) => {
    const res = await i.post('/sign-up/email', { ...who, name: 'X' });
    expect(res.status, await res.clone().text()).toBe(200);
    return { id: ((await res.clone().json()) as { user: { id: string } }).user.id, cookie: cookieOf(res) };
  };
  const keys = createLocalJWKSet((await (await i.send('/jwks', {})).json()) as JSONWebKeySet);
  const names: Record<string, string> = { [desk.clientId]: 'desk', [shop.clientId]: 'shop' };
  /** What waits for the platform, each token checked as an app checks it: which app, and who or what ended. */
  const told = async () => {
    const out: string[] = [];
    for (const { scopeId, logoutToken } of await i.takeLogouts()) {
      const { payload, protectedHeader } = await jwtVerify(logoutToken, keys, { issuer: ORIGIN, requiredClaims: ['jti'] });
      expect(protectedHeader.typ).toBe('logout+jwt');
      expect(payload.events).toEqual({ 'http://schemas.openid.net/event/backchannel-logout': {} });
      // It outlives the platform's last attempt.
      // The seconds between the end and its signing are in there too.
      expect(payload.exp! - payload.iat!).toBeGreaterThanOrEqual(DELIVER_LOGOUT_WINDOW_MS / 1000 + 3600);
      const app = [desk, shop].find((a) => a.appScope === scopeId)!;
      expect(payload.aud).toBe(app.clientId);
      out.push([names[app.clientId], ...(payload.sid ? [`sid ${String(payload.sid)}`] : []), ...(payload.sub ? [`sub ${payload.sub}`] : [])].join(' '));
    }
    return out.sort();
  };
  const ok = async (res: Response | Promise<Response>) => {
    const r = await res;
    expect(r.status, await r.clone().text()).toBe(200);
    return r;
  };
  const adminCall = (path: string, method: string, body?: unknown) =>
    i.stub.fetch(new Request(`${ORIGIN}/__admin${path}`, {
      method, headers: { origin: ORIGIN, cookie: admin, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
    }));
  return { ...i, admin, desk, shop, signUp, told, ok, adminCall };
}

describe.each(SHAPES)('what the apps are told, people in %s', (_where, partitioned) => {
  it('one session ended: that session and its person, to each app they use', async () => {
    const i = await world(partitioned);
    const bo = await i.signUp(BO);
    const sid = sidOf(await i.desk.openApp(bo.cookie));
    expect(sidOf(await i.shop.openApp(bo.cookie))).toBe(sid);
    await i.openApp(bo.cookie);
    // One of the platform's apps that belongs to another tenant: the platform would refuse to deliver to it.
    const foreign = await i.platformApp('foreign.example.com');
    await runInDurableObject(i.stub, (_i, state) => {
      state.storage.sql.exec("INSERT INTO place_app (app_scope_id, tenant_id, client_id, hostname, name) VALUES (?, ?, ?, 'foreign.example.com', 'F')", foreign.appScope, ulid(), foreign.clientId);
      // And one the platform knows that registered an address of its own.
      state.storage.sql.exec("INSERT INTO platform_client_redirects (app_scope_id, client_id, hostnames, updated_at) SELECT ?, client_id, '[]', 1 FROM oauth_client WHERE backchannel_logout_uri IS NOT NULL", ulid());
    });
    await foreign.openApp(bo.cookie);

    const out = await i.ok(i.post('/sign-out', {}, bo.cookie));
    // The router's kick, so the drain runs now rather than at its next pass.
    expect(out.headers.get(PLATFORM_REQUEST_HEADER)).toBe(i.scope);
    expect(await i.told()).toEqual([`desk sid ${sid} sub ${bo.id}`, `shop sid ${sid} sub ${bo.id}`]);
    // The client that registered its own address: the plugin's POST, and nothing here.
    await vi.waitFor(() => expect(posted).toEqual([LOGOUT_URI]));

    // Its tokens gone, as the prune takes them, and still both apps hear of the next one.
    const phone = await i.signIn(BO);
    const onPhone = sidOf(await i.desk.openApp(phone));
    await i.inPeople((sql) => { sql.exec('DELETE FROM oauth_access_token'); sql.exec('DELETE FROM oauth_refresh_token'); });
    const { sessions } = (await (await i.post('/admin/list-user-sessions', { userId: bo.id }, i.admin)).json()) as { sessions: { token: string }[] };
    await i.ok(i.post('/admin/revoke-user-session', { sessionToken: sessions[0]!.token }, i.admin));
    expect(await i.told()).toEqual([`desk sid ${onPhone} sub ${bo.id}`, `shop sid ${onPhone} sub ${bo.id}`]);

    // One that had run out ended by itself.
    const old = await i.signIn(BO);
    await i.inPeople((sql) => { sql.exec('UPDATE session SET expires_at = 1 WHERE user_id = ?', bo.id); });
    await i.post('/sign-out', {}, old);
    expect(await i.told()).toEqual([]);
  });

  it('the others ended and one stays: one token for each that ended, naming no person', async () => {
    const i = await world(partitioned);
    const bo = await i.signUp(BO);
    const stays = sidOf(await i.desk.openApp(bo.cookie));
    const others = async () => [sidOf(await i.desk.openApp(await i.signIn(BO))), sidOf(await i.desk.openApp(await i.signIn(BO)))];

    const first = await others();
    await i.ok(i.post('/revoke-other-sessions', {}, bo.cookie));
    expect(await i.told()).toEqual(first.map((sid) => `desk sid ${sid}`).sort());

    const second = await others();
    expect(second).not.toContain(stays);
    // A change that leaves the others alone ends nothing.
    await i.ok(i.post('/change-password', { currentPassword: BO.password, newPassword: 'bo-second-password' }, bo.cookie));
    expect(await i.told()).toEqual([]);
    const changed = await i.ok(i.post('/change-password', { currentPassword: 'bo-second-password', newPassword: BO.password, revokeOtherSessions: true }, bo.cookie));
    expect(await i.told()).toEqual(second.map((sid) => `desk sid ${sid}`).sort());
    expect(await i.signedIn(cookieOf(changed))).toBe(true);
  });

  it('a session replaced by its own next step, an SMS code or an invited password: nobody is told', async () => {
    const i = await world(partitioned);
    const bo = await i.signUp(BO);
    await i.desk.openApp(bo.cookie);
    const service = `VA${'b'.repeat(32)}`;
    await i.stub.setInstanceConfig([
      { key: 'TWILIO_ACCOUNT_SID', value: `AC${'a'.repeat(32)}` },
      { key: 'TWILIO_AUTH_TOKEN', value: 'test-auth-token' },
      { key: 'TWILIO_VERIFY_SERVICE_SID', value: service },
    ]);
    vi.mocked(globalThis.fetch).mockImplementation(async (input) =>
      Response.json({ status: new Request(input).url.endsWith('/VerificationCheck') ? 'approved' : 'pending' }));
    await i.inPeople((sql) => { sql.exec('UPDATE user SET email_verified = 1'); });

    const password = await i.signIn(BO);
    await i.ok(i.post('/phone/send', { phoneNumber: '+46701234567' }, password));
    await i.ok(i.post('/phone/verify', { code: '123456' }, password));
    expect(await i.signedIn(password)).toBe(false);
    expect(await i.told()).toEqual([]);

    const invited = await i.signIn(BO);
    await i.inPeople((sql) => {
      sql.exec("DELETE FROM account WHERE user_id = ?", bo.id);
      sql.exec("UPDATE session SET sign_in_provider = 'invitation' WHERE user_id = ?", bo.id);
    });
    await i.ok(i.post('/invitation/password', { password: 'bo-invited-password' }, invited));
    expect(await i.signedIn(invited)).toBe(false);
    expect(await i.told()).toEqual([]);
  });

  it('the person shut out: one token for each app, naming the person alone', async () => {
    const i = await world(partitioned);
    const bo = await i.signUp(BO);
    const all = [`desk sub ${bo.id}`, `shop sub ${bo.id}`];
    const twoDevices = async () => {
      const laptop = await i.signIn(BO);
      await i.desk.openApp(laptop);
      await i.shop.openApp(laptop);
      await i.desk.openApp(await i.signIn(BO));
      return laptop;
    };
    const resetLink = async () => {
      await i.ok(i.post('/request-password-reset', { email: BO.email, redirectTo: '/reset-password' }));
      return runInDurableObject(i.stub, (_i, state) => /reset-password\/([A-Za-z0-9]+)/.exec(String(
        state.storage.sql.exec("SELECT payload FROM platform_request WHERE payload LIKE '%reset-password/%' ORDER BY rowid DESC LIMIT 1").one().payload))![1]!);
    };

    await i.ok(i.post('/revoke-sessions', {}, await twoDevices()));
    expect(await i.told()).toEqual(all);
    await twoDevices();
    await i.ok(i.post('/admin/revoke-user-sessions', { userId: bo.id }, i.admin));
    expect(await i.told()).toEqual(all);
    // No session left here, and the apps may still have theirs.
    await i.ok(i.post('/admin/revoke-user-sessions', { userId: bo.id }, i.admin));
    expect(await i.told()).toEqual(all);

    await twoDevices();
    const token = await resetLink();
    expect((await i.post('/reset-password', { token, newPassword: 'short' })).status).toBe(400);
    expect(await i.told()).toEqual([]);
    await i.ok(i.post('/reset-password', { token, newPassword: BO.password }));
    expect(await i.told()).toEqual(all);

    await twoDevices();
    await i.ok(i.post('/admin/ban-user', { userId: bo.id }, i.admin));
    expect(await i.told()).toEqual(all);
    await i.ok(i.post('/admin/unban-user', { userId: bo.id }, i.admin));
    await twoDevices();
    // An administrator cannot delete themselves here, so nothing of theirs ends.
    const ann = (await (await i.send('/get-session', { cookie: i.admin })).json()) as { user: { id: string } };
    await i.desk.openApp(i.admin);
    expect((await i.adminCall(`/users/${ann.user.id}`, 'DELETE')).status).toBeGreaterThanOrEqual(400);
    expect(await i.told()).toEqual([]);
    await i.ok(i.adminCall(`/users/${bo.id}`, 'DELETE'));
    expect(await i.told()).toEqual(all);
  });

  it('SCIM active: false, and not its dry run', async () => {
    const i = await world(partitioned);
    const { id, scim } = await provisionBo(i, i.admin);
    await i.desk.openApp(await i.signIn(BO));
    await i.ok(scim(false, '?dryRun=true'));
    expect(await i.told()).toEqual([]);
    await i.ok(scim(false));
    expect(await i.told()).toEqual([`desk sub ${id}`]);
  });

  // Creates and deactivates 40 people through the real server, in partitions one call each: well over the usual 2 s.
  it('a SCIM bulk deactivation of more people than there is room for: every app hears of each', async () => {
    const i = await world(partitioned);
    const { bulk } = await provisionBo(i, i.admin);
    const count = MAX_PENDING_LOGOUTS_PER_APP + 8;
    const made = await bulk(Array.from({ length: count }, (_, n) => ({
      method: 'POST', path: '/Users', bulkId: `b${n}`,
      data: { schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: `u${n}`, emails: [{ value: `u${n}@bulk.test`, primary: true }] },
    })));
    const ids = made.map((o) => o.location!.split('/').pop()!);
    expect(new Set(ids).size).toBe(count);
    await i.inPeople((sql) => {
      for (const app of [i.desk, i.shop]) sql.exec("INSERT INTO user_client_activity (user_id, client_id, last_token_at) SELECT user_id, ?, 1 FROM scim_user WHERE user_name <> 'bo'", app.clientId);
    });
    const patch = (id: string) => ({ method: 'PATCH', path: `/Users/${id}`, data: {
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', value: { active: false } }] } });
    await bulk(ids.map(patch));

    const all: string[] = [];
    const rounds: number[] = [];
    for (;;) {
      const some = await i.told();
      if (!some.length) break;
      all.push(...some);
      rounds.push(some.length);
      // The drain's own read is what puts the rest in the journal.
      await i.stub.listPlatformRequests(i.tenantId, i.scope);
    }
    expect(all.sort()).toEqual(['desk', 'shop'].flatMap((app) => ids.map((id) => `${app} sub ${id}`)).sort());
    expect(rounds).toEqual([2 * MAX_PENDING_LOGOUTS_PER_APP, 2 * 8]);
    const left = await runInDurableObject(i.stub, (_i, state) => ({
      waiting: state.storage.sql.exec('SELECT * FROM waiting_logout').toArray(),
      journal: JSON.stringify(state.storage.sql.exec("SELECT * FROM platform_request WHERE kind = 'deliver-logout'").toArray()),
    }));
    expect(left.waiting).toEqual([]);
    expect(ids.filter((id) => left.journal.includes(id))).toEqual([]);

  }, 60_000);

  it('an erased person waits by id alone, and an app that was down for the whole window still hears of them', async () => {
    const i = await world(partitioned);
    const bo = await i.signUp(BO);
    await i.desk.openApp(bo.cookie);
    await i.ok(i.adminCall(`/users/${bo.id}`, 'DELETE'));
    const giveUp = await runInDurableObject(i.stub, (_i, state) => {
      state.storage.sql.exec("UPDATE platform_request SET requested_at = '2020-01-01T00:00:00.000Z' WHERE kind = 'deliver-logout'");
      return String(state.storage.sql.exec("SELECT id FROM platform_request WHERE kind = 'deliver-logout'").one().id);
    });
    await i.stub.settlePlatformRequest(i.tenantId, i.scope, giveUp, { status: 'failed', lastError: 'gave up' });
    const row = await runInDurableObject(i.stub, (_i, state) => state.storage.sql.exec('SELECT * FROM waiting_logout').one());
    expect(row).toMatchObject({ user_id: bo.id, clients: JSON.stringify([i.desk.clientId]) });
    expect(JSON.stringify(row)).not.toContain(BO.email);
    await i.stub.listPlatformRequests(i.tenantId, i.scope);
    expect(await i.told()).toEqual([`desk sub ${bo.id}`]);
  });

  it('a merge: the account that retires, once it has', async () => {
    const i = await world(partitioned);
    const bo = await i.signUp(BO);
    const cy = await i.signUp(CY);
    await i.desk.openApp(bo.cookie);
    await i.shop.openApp(cy.cookie);
    // Two passwords: refused. Across partitions a merge is refused always.
    expect((await i.adminCall(`/users/${bo.id}/merge`, 'POST', { from: cy.id })).status).toBe(409);
    expect(await i.told()).toEqual([]);
    if (partitioned) return;
    await i.inPeople((sql) => { sql.exec('DELETE FROM account WHERE user_id = ?', cy.id); });
    await i.ok(i.adminCall(`/users/${bo.id}/merge`, 'POST', { from: cy.id }));
    expect(await i.told()).toEqual([`shop sub ${cy.id}`]);
  });
});

it('a ban through another of the issuer’s hostnames is believed by an app configured with the first', async () => {
  const i = await world(false);
  const bo = await i.signUp(BO);
  await i.desk.openApp(bo.cookie);
  const other = 'https://other.auth-server.test';
  const at = (path: string, body: unknown, cookie = '') => i.stub.fetch(new Request(`${other}/api/auth${path}`, {
    method: 'POST', headers: { origin: other, cookie, 'content-type': 'application/json', 'sec-fetch-mode': 'cors' }, body: JSON.stringify(body),
  }));
  const admin = cookieOf(await i.ok(at('/sign-in/email', ANN)));
  await i.ok(at('/admin/ban-user', { userId: bo.id }, admin));
  const [request, ...rest] = await i.takeLogouts();
  expect(rest).toEqual([]);

  // The app's own check, reading the issuer's documents where the app is told to.
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => i.stub.fetch(new Request(input as RequestInfo, init as RequestInit)));
  await expect(verifyLogoutToken({ OIDC_ISSUER: ORIGIN, OIDC_CLIENT_ID: i.desk.clientId }, request!.logoutToken))
    .resolves.toMatchObject({ issuer: ORIGIN, sub: bo.id });
});
