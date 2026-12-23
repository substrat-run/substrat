/**
 * An administrator revoking all of a person's sessions ends every token applications hold for them
 * too, and blocks nobody, on the real `AuthServerDO`: with its people in its own object, and in
 * partition objects (K-71). And what a grant running at that moment may leave behind.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANN, BO, SHAPES, cookieOf, issuer } from './issuer-world.js';

beforeEach(() => { vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 200 })); });
afterEach(() => { vi.restoreAllMocks(); });

async function world(partitioned: boolean) {
  const i = await issuer(partitioned);
  const admin = await i.signIn(ANN);
  const signUp = await i.post('/sign-up/email', { ...BO, name: 'Bo' });
  expect(signUp.status, await signUp.clone().text()).toBe(200);
  const { user } = (await signUp.clone().json()) as { user: { id: string } };
  /** What still works of Bo's, by row id. */
  const live = async () => (await i.inPeople((sql) => sql.exec(
    'SELECT id FROM oauth_refresh_token WHERE user_id = ?1 AND revoked IS NULL UNION ALL SELECT id FROM oauth_access_token WHERE user_id = ?1 AND revoked IS NULL', user.id).toArray())).flat().map((r) => r.id);
  return { ...i, admin, id: user.id, laptop: cookieOf(signUp), live };
}

const invalidGrant = async (res: Response) =>
  expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([400, 'invalid_grant']);

/** Every token of the person a row being written belongs to ends, as `endIssuedTokens` ends them. */
const SWEEP = `
  UPDATE oauth_access_token SET revoked = 1, refresh_id = NULL WHERE user_id = NEW.user_id;
  DELETE FROM oauth_refresh_token WHERE user_id = NEW.user_id;`;
const COLUMNS = 'client_id, user_id, scopes, expires_at, created_at';

describe.each(SHAPES)('revoking all of a person’s sessions, people in %s', (_where, partitioned) => {
  it('ends their sessions and every token, blocks nobody, and is an administrator’s alone', async () => {
    const i = await world(partitioned);
    const annApp = await i.openApp(i.admin);
    const phone = await i.signIn(BO);
    const held = [await i.openApp(i.laptop), await i.openApp(phone)];
    // Signed out since: no session of its own is left, and its refresh token works on.
    const tablet = await i.signIn(BO);
    held.push(await i.openApp(tablet));
    expect((await i.post('/sign-out', {}, tablet)).status).toBe(200);
    const code = await i.authorize(phone);

    // Refused: nothing of anybody's ends.
    const ann = (await (await i.send('/get-session', { cookie: i.admin })).json()) as { user: { id: string } };
    expect((await i.post('/admin/revoke-user-sessions', { userId: ann.user.id }, i.laptop)).status).toBe(403);
    expect(await i.userinfo(annApp)).toBe(200);

    // Neither one session revoked nor a person ending their others touches a refresh token.
    const rotate = async (n: number) => {
      const res = await i.refresh(held[n]!);
      expect(res.status, await res.clone().text()).toBe(200);
      held[n] = (await res.json()) as (typeof held)[number];
    };
    const sessions = (await (await i.post('/admin/list-user-sessions', { userId: i.id }, i.admin)).json()) as { sessions: { token: string }[] };
    expect(sessions.sessions).toHaveLength(2);
    const spare = await i.signIn(BO);
    const spareApp = await i.openApp(spare);
    expect((await i.post('/revoke-other-sessions', {}, phone)).status).toBe(200);
    expect([await i.signedIn(i.laptop), await i.signedIn(spare), await i.signedIn(phone)]).toEqual([false, false, true]);
    held.push(spareApp);
    for (const n of [0, 2, 3]) await rotate(n);
    const left = (await (await i.post('/admin/list-user-sessions', { userId: i.id }, i.admin)).json()) as { sessions: { token: string }[] };
    const other = await i.signIn(BO);
    expect((await i.post('/admin/revoke-user-session', { sessionToken: left.sessions[0]!.token }, i.admin)).status).toBe(200);
    expect(await i.signedIn(phone)).toBe(false);
    await rotate(1);

    const revoked = await i.post('/admin/revoke-user-sessions', { userId: i.id }, i.admin);
    expect([revoked.status, await revoked.json()]).toEqual([200, { success: true }]);
    expect(await i.live()).toEqual([]);
    expect(await i.signedIn(other)).toBe(false);
    for (const t of held) {
      expect(await i.userinfo(t)).toBe(401);
      await invalidGrant(await i.refresh(t));
    }
    expect((await i.redeem(code)).status).toBe(400);

    const again = await i.openApp(await i.signIn(BO));
    expect(await i.userinfo(again)).toBe(200);
    // An old device trying its refused token does not end the new sign-in.
    await invalidGrant(await i.refresh(held[0]!));
    expect((await i.refresh(again)).status).toBe(200);

    expect(await i.signedIn(i.admin)).toBe(true);
    expect((await i.refresh(annApp)).status).toBe(200);
  });

  it('a grant it overtakes leaves nothing that works, and a sign-in made since stays', async () => {
    const i = await world(partitioned);
    const app = await i.openApp(i.laptop);
    expect((await i.post('/sign-out', {}, i.laptop)).status).toBe(200);

    // The revoke lands after the grant spent its token and before it stores the next one, and Bo has
    // signed in again by then.
    await i.inPeople((sql) => sql.exec(`CREATE TRIGGER overtaken BEFORE INSERT ON oauth_refresh_token WHEN NEW.id <> 'since' BEGIN ${SWEEP}
      INSERT INTO oauth_refresh_token (id, token, ${COLUMNS}) VALUES ('since', 'since', NEW.client_id, NEW.user_id, NEW.scopes, NEW.expires_at, NEW.created_at);
    END`));
    await invalidGrant(await i.refresh(app));
    expect(await i.live()).toEqual(['since']);

    // A code's rows name its session, which the revoke ends first: the store refuses such a row.
    await expect(i.inPeople((sql) => sql.exec(`INSERT INTO oauth_refresh_token (id, token, session_id, ${COLUMNS})
      SELECT 'code', 'code', 'ended', ${COLUMNS} FROM oauth_refresh_token WHERE id = 'since'`).toArray())).rejects.toThrow('FOREIGN KEY');
  });

  // The ban writes its flag first, so failing after it would leave the person blocked and their tokens standing.
  it.each(['/admin/revoke-user-sessions', '/admin/ban-user'])('%s ends a pair of tokens written while it ends the others', async (door) => {
    const i = await world(partitioned);
    await i.openApp(i.laptop);
    await i.inPeople((sql) => sql.exec(`CREATE TRIGGER between_statements AFTER UPDATE OF refresh_id ON oauth_access_token
      WHEN NOT EXISTS (SELECT 1 FROM oauth_refresh_token WHERE id = 'late') BEGIN
        INSERT INTO oauth_refresh_token (id, token, ${COLUMNS}) VALUES ('late', 'late', NEW.client_id, NEW.user_id, NEW.scopes, NEW.expires_at, NEW.created_at);
        INSERT INTO oauth_access_token (id, token, refresh_id, ${COLUMNS}) VALUES ('late-access', 'late-access', 'late', NEW.client_id, NEW.user_id, NEW.scopes, NEW.expires_at, NEW.created_at);
      END`));
    const ended = await i.post(door, { userId: i.id }, i.admin);
    expect(ended.status, await ended.clone().text()).toBe(200);
    // The pair was written at all.
    expect((await i.inPeople((sql) => sql.exec("SELECT revoked IS NOT NULL AS revoked, refresh_id FROM oauth_access_token WHERE id = 'late-access'").toArray())).flat())
      .toEqual([{ revoked: 1, refresh_id: null }]);
    expect(await i.live()).toEqual([]);
  });
});
