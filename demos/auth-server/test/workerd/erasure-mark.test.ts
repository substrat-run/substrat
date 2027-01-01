/** The erasure mark (`src/erasure-mark.ts`) on the real `AuthServerDO`: it is written with a deletion, and never stands in the way of a start. */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { putBankIdConfig, type BankIdTransport } from '../../src/bankid.js';
import { bankidPlaceholderAddress } from '../../src/placeholder-address.js';
import { ANN, BO, ORIGIN, issuer, provisionBo, type World } from './issuer-world.js';

afterEach(() => { vi.restoreAllMocks(); });

const aTime = expect.stringMatching(/^\d{4}-.*Z$/);
const mark = ({ stub }: World) =>
  runInDurableObject(stub, async (object) => {
    const { rows } = await object.introspectTable('config', 200, 0);
    return Object.fromEntries(rows.filter(([key]) => key === 'erasures_recorded_since' || key === 'last_erased_at')) as Record<string, unknown>;
  });
const sql = ({ stub }: World, ...statements: string[]) =>
  runInDurableObject(stub, (_object, state) => { for (const s of statements) state.storage.sql.exec(s); });
const restart = ({ stub }: World) => evictDurableObject(stub as unknown as DurableObjectStub);

it('marks a person an administrator deletes, who can sign up again', async () => {
  const i = await issuer(false);
  const before = await mark(i);
  expect(before).toEqual({ erasures_recorded_since: aTime });
  const signUp = async () => {
    const res = await i.post('/sign-up/email', { ...BO, name: 'Bo' });
    expect(res.status, await res.clone().text()).toBe(200);
    return ((await res.json()) as { user: { id: string } }).user.id;
  };
  const bo = await signUp();
  const cookie = await i.signIn(ANN);
  const deleted = await i.stub.fetch(new Request(`${ORIGIN}/__admin/users/${bo}`, { method: 'DELETE', headers: { origin: ORIGIN, cookie } }));
  expect(deleted.status, await deleted.clone().text()).toBe(200);
  expect(await mark(i)).toEqual({ ...before, last_erased_at: aTime });
  expect(await signUp()).not.toBe(bo);
});

it('starts and signs people in where the mark cannot be set up, claiming no record until a start can', async () => {
  const i = await issuer(false);
  await sql(i, 'DROP TRIGGER user_erased_mark',
    "CREATE TRIGGER refused BEFORE INSERT ON config WHEN NEW.key = 'erasures_recorded_since' BEGIN SELECT RAISE(ABORT, 'refused'); END");
  await restart(i);
  expect(await mark(i)).toEqual({});
  await i.signIn(ANN);
  await sql(i, 'DROP TRIGGER refused');
  await restart(i);
  expect(await mark(i)).toEqual({ erasures_recorded_since: aTime });
});

/** Everything the issuer keeps about its people and what they are signed in with. */
const accounts = ({ stub }: World) =>
  runInDurableObject(stub, (_object, state) => Object.fromEntries(
    ['user', 'account', 'session', 'oauth_access_token', 'oauth_refresh_token', 'oauth_consent', 'user_activity', 'user_client_activity']
      .map((table) => [table, state.storage.sql.exec(`SELECT * FROM ${table} ORDER BY 1, 2`).toArray()])));

const PNR = '198001019876';
/** BankID's API, completing every order for `PNR`. */
const bankid = (): BankIdTransport => {
  let orders = 0;
  return async (url) => ({
    status: 200,
    body: url.endsWith('/auth')
      ? { orderRef: `order-${++orders}`, autoStartToken: 'a', qrStartToken: 'q', qrStartSecret: 's' }
      : {
        orderRef: 'x', status: 'complete',
        completionData: { user: { personalNumber: PNR, name: 'Bo Ek', givenName: 'Bo', surname: 'Ek' }, device: { ipAddress: '192.0.2.1' }, signature: 's', ocspResponse: 'o' },
      },
  });
};
/** Bo's other account: BankID, and a placeholder for an address. */
const bankidAccount = (i: World) => sql(i,
  `INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES ('bankid-bo', 'Bo Ek', '${bankidPlaceholderAddress()}', 0, 1, 1)`,
  `INSERT INTO account (id, account_id, provider_id, user_id, created_at, updated_at) VALUES ('bankid-row', '${PNR}', 'bankid', 'bankid-bo', 1, 1)`,
  "INSERT INTO session (id, expires_at, token, created_at, updated_at, user_id) VALUES ('bankid-session', 9999999999999, 'bankid-token', 1, 1, 'bankid-bo')");

type Try = (i: World, by: { admin: string; bo: string; boId: string; remove(): Promise<Response> }) => Promise<{ status: number; says: string }>;
const answered = async (res: Response) => ({ status: res.status, says: await res.text() });
const DOORS: Record<string, [refused: number, attempt: Try]> = {
  'a merge by an administrator': [503, async (i, { admin, boId }) => answered(await i.stub.fetch(new Request(`${ORIGIN}/__admin/users/${boId}/merge`, {
    method: 'POST', headers: { origin: ORIGIN, cookie: admin, 'content-type': 'application/json' }, body: JSON.stringify({ from: 'bankid-bo' }),
  })))],
  'a merge a person starts by connecting BankID': [409, async (i, { bo }) => {
    const { orderRef } = (await (await i.post('/bankid/start', { link: true }, bo)).json()) as { orderRef: string };
    return answered(await i.post('/bankid/collect', { orderRef }, bo));
  }],
  'a deletion by an administrator': [503, async (i, { admin }) => answered(await i.stub.fetch(new Request(`${ORIGIN}/__admin/users/bankid-bo`, { method: 'DELETE', headers: { origin: ORIGIN, cookie: admin } })))],
  'a deletion over SCIM': [503, async (_i, { remove }) => answered(await remove())],
};

describe.each(Object.entries(DOORS))('%s, where the mark cannot be written', (_door, [refused, attempt]) => {
  it('changes nothing and says to try again, and the next try goes through', async () => {
    const i = await issuer(false);
    await runInDurableObject(i.stub, (object, state) => {
      const transport = bankid();
      vi.spyOn(object as unknown as { bankidTransport(): unknown }, 'bankidTransport').mockReturnValue({ kind: 'direct', transport });
      putBankIdConfig(state.storage.sql, { environment: 'test', clientCert: 'CERT', clientKey: 'KEY', allowSignup: true, disabled: false });
    });
    const admin = await i.signIn(ANN);
    const { id: boId, remove } = await provisionBo(i, admin);
    await sql(i, `UPDATE user SET email_verified = 1 WHERE id = '${boId}'`);
    const by = { admin, bo: await i.signIn(BO), boId, remove };
    await i.openApp(by.bo);
    await bankidAccount(i);
    await sql(i, "CREATE TRIGGER no_mark BEFORE INSERT ON config WHEN NEW.key = 'last_erased_at' BEGIN SELECT RAISE(ABORT, 'no mark'); END");
    const before = await accounts(i);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    const first = await attempt(i, by);
    expect(first.status, first.says).toBe(refused);
    expect(first.says).toMatch(/nothing was changed\. (Try again|Start again with BankID)\./);
    expect(await accounts(i)).toEqual(before);
    expect(await mark(i)).not.toHaveProperty('last_erased_at');
    const lines = errors.mock.calls.flat().map(String).filter((line) => line.includes('nothing was changed'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('no mark');
    expect(lines[0]).not.toMatch(new RegExp(`${BO.email}|Bo Ek|bankid\\.placeholder|${PNR}`));

    await sql(i, 'DROP TRIGGER no_mark');
    const second = await attempt(i, by);
    expect([200, 204], second.says).toContain(second.status);
    expect((await accounts(i)).user).toHaveLength(2);
    expect(await mark(i)).toMatchObject({ last_erased_at: aTime });
  });
});
