/** The erasure mark (`src/erasure-mark.ts`) on the real `AuthServerDO`: it is written with a deletion, and never stands in the way of a start. */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { ANN, BO, ORIGIN, issuer, type World } from './issuer-world.js';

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
