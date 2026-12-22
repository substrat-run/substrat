/**
 * Blocking a person ends everything they were signed in with, on the real `AuthServerDO`, and gives
 * them nothing new while it lasts: every session, every token an application holds for them, and
 * the token grant itself. By each door that blocks somebody, on an issuer keeping its people in its
 * own object and on one keeping them in partition objects (K-71).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANN, BO, ORIGIN, SHAPES, issuer } from './issuer-world.js';

beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 200 })); });
afterEach(() => { vi.restoreAllMocks(); });

type World = Awaited<ReturnType<typeof issuer>>;
type Door = { block(i: World, admin: string, id: string, scim: ScimSet): Promise<Response>; lift(i: World, admin: string, id: string, scim: ScimSet): Promise<Response | void> };
type ScimSet = (active: boolean) => Promise<Response>;

/** Every way a person is blocked here, and how that block ends. */
const DOORS: Record<string, Door> = {
  'an administrator’s ban, lifted': {
    block: (i, admin, id) => i.post('/admin/ban-user', { userId: id }, admin),
    lift: (i, admin, id) => i.post('/admin/unban-user', { userId: id }, admin),
  },
  // Written by the endpoint that edits a user. Nothing runs when it ends: the flag stays until a sign-in.
  'a timed ban, run out': {
    block: (i, admin, id) => i.post('/admin/update-user', { userId: id, data: { banned: true } }, admin),
    lift: async (i) => {
      await i.inPeople((sql) => { sql.exec('UPDATE user SET ban_expires = 1 WHERE banned = 1'); });
    },
  },
  'SCIM active: false, then true': {
    block: (_i, _admin, _id, scim) => scim(false),
    lift: (_i, _admin, _id, scim) => scim(true),
  },
};

/** Bo, provisioned over SCIM (it changes only whom it made), with a password to sign in with. */
async function provisionBo(i: World, admin: string): Promise<{ id: string; scim: ScimSet }> {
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
  expect((await i.post('/admin/set-user-password', { userId: id, newPassword: BO.password }, admin)).status).toBe(200);
  const scim: ScimSet = (active) => at(`/scim/v2/Users/${id}`, bearer, 'PATCH', {
    schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', value: { active } }],
  });
  return { id, scim };
}

describe.each(SHAPES)('blocking a person, people in %s', (_where, partitioned) => {
  it.each(Object.entries(DOORS))('%s: ends what they had, and none of it comes back', async (_door, { block, lift }) => {
    const i = await issuer(partitioned);
    const admin = await i.signIn(ANN);
    const annApp = await i.openApp(admin);
    const { id, scim } = await provisionBo(i, admin);
    const laptop = await i.signIn(BO);
    const phone = await i.signIn(BO);
    const held = [await i.openApp(laptop), await i.openApp(phone)];
    // Holds no ID token, so nothing in the answer names the person it was issued for.
    const raced = await i.openApp(laptop, 'offline_access');
    const code = await i.authorize(phone);
    const stored = (await i.inPeople((sql) => sql.exec('SELECT * FROM oauth_refresh_token WHERE user_id = ? AND scopes NOT LIKE ?', id, '%openid%').toArray())).flat();
    expect(stored).toHaveLength(1);

    const blocked = await block(i, admin, id, scim);
    expect(blocked.status, await blocked.clone().text()).toBe(200);

    // Read before anything is presented: the token endpoint ends what a blocked person presents, and
    // a token nobody tried during the block must be gone all the same.
    const live = () => i.inPeople((sql) => sql.exec(
      'SELECT id FROM oauth_refresh_token WHERE user_id = ?1 UNION ALL SELECT id FROM oauth_access_token WHERE user_id = ?1 AND revoked IS NULL', id).toArray());
    expect((await live()).flat()).toEqual([]);

    const refused = async (res: Response) => expect(res.status, await res.clone().text()).toBe(400);
    const allEnded = async () => {
      expect([await i.signedIn(laptop), await i.signedIn(phone)]).toEqual([false, false]);
      for (const t of held) {
        expect(await i.userinfo(t)).toBe(401);
        await refused(await i.refresh(t));
      }
      await refused(await i.redeem(code));
    };
    await allEnded();
    expect((await i.post('/sign-in/email', BO)).status).toBe(403);

    // A grant already running when the block swept writes its row after it. Such a row buys nothing,
    // and presenting it removes it.
    const plant = () => i.inPeople((sql) => {
      if (!sql.exec('SELECT 1 FROM user WHERE id = ?', id).toArray().length) return;
      const row = { ...stored[0]!, session_id: null };
      sql.exec(`INSERT INTO oauth_refresh_token (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`, ...Object.values(row));
    });
    await plant();
    const late = await i.refresh(raced);
    expect([late.status, ((await late.json()) as { error: string }).error]).toEqual([400, 'invalid_grant']);
    expect((await live()).flat()).toEqual([]);

    const lifted = await lift(i, admin, id, scim);
    if (lifted) expect(lifted.status, await lifted.clone().text()).toBe(200);
    await allEnded();
    await refused(await i.refresh(raced));
    const again = await i.openApp(await i.signIn(BO));
    expect(await i.userinfo(again)).toBe(200);
    // An old device trying its refused token does not end the new sign-in.
    await refused(await i.refresh(held[0]!));
    // Only what OAuth names is in an answer: from a code, a refresh, and that refresh repeated in its grace.
    for (const answer of [again, await (await i.refresh(again)).json(), await (await i.refresh(again)).json()]) {
      expect(Object.keys(answer as object).sort()).toEqual(['access_token', 'expires_at', 'expires_in', 'id_token', 'refresh_token', 'scope', 'token_type']);
    }

    expect(await i.signedIn(admin)).toBe(true);
    expect((await i.refresh(annApp)).status).toBe(200);
  });
});
