/**
 * Going back to an earlier point (`src/rewind-door.ts`) on the real `AuthServerDO` and its keeper. The
 * provider's calls do not exist locally, so {@link provider} stands in for them: a bookmark is a copy of
 * everything the object stores, and a restart after `restore` puts it back, key-value storage included.
 */
import { env, evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import { issuerRewindAddress } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import type { AuthServerDO } from '../../src/auth-do.js';
import { ISSUER_CLOSED, type IssuerRewindOutcome } from '../../src/do-contract.js';
import { keeperName } from '../../src/rewind-keeper.js';
import { CLOSED_AT, CLOSED_AT_LEAST_MS, NOTE } from '../../src/rewind.js';
import { ANN, BO, ORIGIN, issuer, provisionBo, type World } from './issuer-world.js';

afterEach(() => { vi.restoreAllMocks(); });

type Stored = { triggers: string[]; tables: [string, Record<string, SqlStorageValue>[]][]; kv: [string, unknown][] };
const rowsOf = (sql: SqlStorage, type: 'table' | 'trigger') =>
  sql.exec<{ name: string; sql: string }>("SELECT name, sql FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf%' ESCAPE '\\'", type).toArray();

const copy = ({ sql, kv }: DurableObjectStorage): Stored => structuredClone({
  triggers: rowsOf(sql, 'trigger').map((t) => t.sql),
  tables: rowsOf(sql, 'table').map((t) => [t.name, sql.exec(`SELECT * FROM "${t.name}"`).toArray()]),
  kv: [...kv.list()],
});
const putBack = (storage: DurableObjectStorage, was: Stored) => storage.transactionSync(() => {
  const { sql, kv } = storage;
  sql.exec('PRAGMA defer_foreign_keys = ON');
  for (const t of rowsOf(sql, 'trigger')) sql.exec(`DROP TRIGGER "${t.name}"`);
  for (const t of rowsOf(sql, 'table')) sql.exec(`DELETE FROM "${t.name}"`);
  for (const [table, rows] of was.tables) {
    for (const row of rows) {
      const columns = Object.keys(row);
      sql.exec(`INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join()}) VALUES (${columns.map(() => '?').join()})`, ...Object.values(row));
    }
  }
  for (const t of was.triggers) sql.exec(t);
  for (const [key] of [...kv.list()]) kv.delete(key);
  for (const [key, value] of was.kv) kv.put(key, value);
});

const objectOf = (i: World) => i.stub as unknown as DurableObjectStub<AuthServerDO>;

/** Give `i` the provider's calls. `restart` is the restart they ask for: the copy is put back, if one was armed. */
async function provider(i: World) {
  const bookmarks: Stored[] = [];
  let armed: string | undefined;
  let asked = 0;
  const calls = {
    current: async (storage: DurableObjectStorage) => `b${bookmarks.push(copy(storage)) - 1}`,
    restore: async (bookmark: string) => { armed = bookmark; },
  };
  type Inside = { ctx: DurableObjectState };
  await runInDurableObject(objectOf(i), (object) => {
    let proto = Object.getPrototypeOf(object) as object;
    while (!Object.hasOwn(proto, 'pointInTime')) proto = Object.getPrototypeOf(proto) as object;
    const inside = proto as unknown as { pointInTime(): unknown; restartSoon(): void };
    vi.spyOn(inside, 'pointInTime').mockImplementation(function (this: unknown) {
      const { ctx } = this as Inside;
      return { current: () => calls.current(ctx.storage), restore: calls.restore };
    });
    vi.spyOn(inside, 'restartSoon').mockImplementation(() => { asked++; });
  });
  const restart = async (without?: string) => {
    const to = armed;
    armed = undefined;
    if (to) {
      await runInDurableObject(objectOf(i), (_o, { storage }) => {
        putBack(storage, bookmarks[Number(to.slice(1))]!);
        if (without) storage.kv.delete(without);
      });
    }
    await evictDurableObject(objectOf(i));
  };
  return { calls, restart, asked: () => asked };
}

const at = (i: World) => issuerRewindAddress.parse({ tenantId: i.tenantId, scopeId: i.scope });
const ok = async <T>(answer: Promise<IssuerRewindOutcome<T>>): Promise<T> => {
  const out = await answer;
  if (!out.ok) throw new Error(`${out.status}: ${out.error}`);
  return out.value;
};
const point = async (i: World, reason: 'staff' | 'undo') => (await ok(objectOf(i).rewindPoint({ ...at(i), reason }))).id;
/** Everything the control plane sends to go back to `pointId`. */
const goBack = async (i: World, pointId: string) => {
  const undoId = await point(i, 'undo');
  const rewindId = ulid();
  await ok(objectOf(i).rewindStart({ ...at(i), rewindId, pointId, undoId }));
  return { rewindId, undoId };
};
/** As if the issuer had been closed long enough. */
const waited = (i: World) => runInDurableObject(objectOf(i), (_o, { storage }) => { storage.kv.put(CLOSED_AT, Date.now() - CLOSED_AT_LEAST_MS); });
const end = async (i: World) => {
  await objectOf(i).rewindState(at(i));
  await waited(i);
  return ok(objectOf(i).rewindEnd(at(i)));
};
const state = async (i: World) => (await ok(objectOf(i).rewindState(at(i)))).state;
const settled = async (i: World, rewindId: string) => (await ok(objectOf(i).rewindSettle({ ...at(i), rewindId }))).outcome;
const person = async (i: World, id: string) =>
  (await i.inPeople((sql) => sql.exec('SELECT name, banned, ban_reason, ban_expires FROM user WHERE id = ?', id).toArray()[0]))[0];
/** The status, with the answer read: one left open keeps the object from restarting. */
const status = async (answer: Promise<Response>): Promise<number> => {
  const res = await answer;
  await res.text();
  return res.status;
};
const session = (i: World, cookie: string) => status(i.send('/get-session', { cookie }));
const signInStatus = (i: World, who: typeof BO) => status(i.post('/sign-in/email', who));

it('goes back, stays closed until everything it brought back has ended, and can be undone', async () => {
  const i = await issuer(false);
  const { restart, asked } = await provider(i);
  const admin = await i.signIn(ANN);
  const { id, scim } = await provisionBo(i, admin);
  const old = await i.openApp(await i.signIn(BO));
  const name = (await person(i, id))!.name;
  const good = await point(i, 'staff');

  // Since then: Bo is shut out by SCIM, and a mistake changed a name.
  expect(await status(scim(false))).toBe(200);
  await i.inPeople((sql) => { sql.exec("UPDATE user SET name = 'wrong'"); });
  const { rewindId, undoId } = await goBack(i, good);
  expect(asked()).toBe(1);
  // Accepted now, any of these would be lost in silence.
  await expect(async () => i.inPeople((sql) => { sql.exec('DELETE FROM user'); })).rejects.toThrow('being taken back');
  await expect(async () => i.inPeople((sql) => { sql.exec('UPDATE user SET banned = 1'); })).rejects.toThrow('being taken back');
  expect(await settled(i, rewindId)).toBe('restarting');
  await restart();

  expect(await session(i, admin)).toBe(503);
  await expect(async () => objectOf(i).listPlatformRequests(i.tenantId, i.scope)).rejects.toThrow(ISSUER_CLOSED);
  expect(await objectOf(i).claimWireNonce('A'.repeat(22), Date.now() + 60_000)).toBe(true);
  expect(await settled(i, rewindId)).toBe('rewound');
  expect(await objectOf(i).rewindEnd(at(i))).toMatchObject({ ok: false, status: 409 });
  const report = await end(i);
  expect(report).toMatchObject({ rewindIds: [rewindId], shutOutAgain: 1, administratorsRemoved: [], administratorsLost: [], clientsStopped: [], clientsLost: [], shutOutByRewind: [] });
  expect(report.signInsEnded).toBeGreaterThan(0);

  expect(await settled(i, rewindId)).toBe('ended');
  expect(await ok(objectOf(i).rewindEnd(at(i)))).toEqual(report);
  expect(await i.signedIn(admin)).toBe(false);
  expect(await status(i.refresh(old))).not.toBe(200);
  expect(await person(i, id)).toMatchObject({ name, banned: 1 });
  expect(await signInStatus(i, BO)).not.toBe(200);
  await i.signIn(ANN);
  // SCIM shut Bo out, so SCIM can let Bo in again.
  expect(await status(scim(true))).toBe(200);
  expect(await signInStatus(i, BO)).toBe(200);

  await goBack(i, undoId);
  await restart();
  await end(i);
  expect(await person(i, id)).toMatchObject({ name: 'wrong' });
});

it('taken back again while closed, shuts out whoever was shut out before the first time', async () => {
  const i = await issuer(false);
  const { restart } = await provider(i);
  const { id } = await provisionBo(i, await i.signIn(ANN));
  const [first, second] = [await point(i, 'staff'), await point(i, 'staff')];
  const expires = Date.now() + 3_600_000;
  await i.inPeople((sql) => { sql.exec("UPDATE user SET banned = 1, ban_reason = 'by hand', ban_expires = ? WHERE id = ?", expires, id); });
  const one = await goBack(i, second);
  await restart();
  const two = await goBack(i, first);
  await restart();
  expect(await state(i)).toBe('rewound');
  expect(await end(i)).toMatchObject({ rewindIds: [one.rewindId, two.rewindId], shutOutAgain: 1 });
  expect(await person(i, id)).toMatchObject({ banned: 1, ban_expires: expires });
});

it('takes away again the administrators and clients that were gone, but for those staff name', async () => {
  const i = await issuer(false);
  const { restart } = await provider(i);
  const { id: bo } = await provisionBo(i, await i.signIn(ANN));
  const [paused, off, removed] = await Promise.all(['a', 'b', 'c'].map(async (n) => (await i.platformApp(`${n}.example.com`)).clientId));
  const run = (statement: string, ...values: unknown[]) => i.inPeople((sql) => sql.exec(statement, ...values).toArray());
  const role = async (id: string) => (await run('SELECT role FROM user WHERE id = ?', id))[0]![0]!.role;
  const disabled = async (id: string) => (await run('SELECT coalesce(disabled, 0) AS off FROM oauth_client WHERE client_id = ?', id))[0]![0]!.off;
  await run('INSERT INTO managed_client (app_scope_id, app_tenant_id, client_id) VALUES (?, ?, ?)', ulid(), ulid(), paused);
  await run("UPDATE user SET role = 'admin,user' WHERE id = ?", bo);
  const good = await point(i, 'staff');
  await run("UPDATE user SET role = 'user' WHERE id = ?", bo);
  await run('UPDATE managed_client SET paused_disabled_before = 0');
  await run('UPDATE oauth_client SET disabled = 1 WHERE client_id IN (?, ?)', paused, off);
  await run('DELETE FROM oauth_client WHERE client_id = ?', removed);
  const { undoId } = await goBack(i, good);
  await expect(async () => run('UPDATE oauth_client SET disabled = 1')).rejects.toThrow('being taken back');
  await restart();

  const back = (await ok(objectOf(i).rewindState(at(i)))).returned!;
  expect(back.administrators).toEqual([bo]);
  expect(back.clients.map((c) => c.clientId).sort()).toEqual([paused, off, removed].sort());
  await waited(i);
  expect(await objectOf(i).rewindEnd({ ...at(i), keep: { administrators: ['nobody'], clients: [] } })).toMatchObject({ ok: false, status: 409 });
  const report = await ok(objectOf(i).rewindEnd({ ...at(i), keep: { administrators: [], clients: [off!] } }));
  expect(report).toMatchObject({ administratorsRemoved: [bo], administratorsLost: [], clientsLost: [], kept: 1 });
  expect([...report.clientsStopped].sort()).toEqual([paused, removed].sort());
  expect([await role(bo), await disabled(paused!), await disabled(off!), await disabled(removed!)]).toEqual(['user', 1, 0, 1]);
  // The platform's pause is the platform's again, so its own resume lifts it.
  expect((await run('SELECT paused_disabled_before AS p FROM managed_client'))[0]).toEqual([{ p: 0 }]);

  // Everybody's role was the damage: the end does not leave the issuer to nobody.
  await run("UPDATE user SET role = 'user'");
  const ann = String((await run('SELECT id FROM user WHERE email = ?', ANN.email))[0]![0]!.id);
  await goBack(i, undoId);
  await restart();
  await objectOf(i).rewindState(at(i));
  await waited(i);
  expect(await objectOf(i).rewindEnd(at(i))).toMatchObject({ ok: false, status: 409 });
  await ok(objectOf(i).rewindEnd({ ...at(i), keep: { administrators: [ann], clients: [] } }));
  expect(await role(ann)).toBe('admin');
});

it('refuses a point from before a deletion, and one it did not record', async () => {
  const i = await issuer(false);
  await provider(i);
  const { remove } = await provisionBo(i, await i.signIn(ANN));
  const before = await point(i, 'staff');
  await new Promise((r) => setTimeout(r, 2));
  expect(await status(remove())).toBe(204);
  await new Promise((r) => setTimeout(r, 2));
  const after = await point(i, 'staff');
  const undoId = await point(i, 'undo');
  for (const pointId of [before, ulid()]) {
    expect(await objectOf(i).rewindStart({ ...at(i), rewindId: ulid(), pointId, undoId })).toMatchObject({ ok: false, status: 409 });
  }
  expect(await state(i)).toBe('open');
  expect(await objectOf(i).rewindCheck({ ...at(i), pointId: after })).toMatchObject({ ok: true });
  expect(await objectOf(i).rewindCheck({ ...at({ ...i, tenantId: ulid() }), pointId: after })).toMatchObject({ ok: false, status: 403 });
});

it('opens again unchanged when the restore cannot be armed', async () => {
  const i = await issuer(false);
  const { calls } = await provider(i);
  const { remove } = await provisionBo(i, await i.signIn(ANN));
  const [pointId, undoId, rewindId] = [await point(i, 'staff'), await point(i, 'undo'), ulid()];
  calls.restore = async () => { throw new Error('refused'); };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(await objectOf(i).rewindStart({ ...at(i), rewindId, pointId, undoId })).toMatchObject({ ok: false, status: 409 });
  expect(await state(i)).toBe('open');
  expect(await settled(i, rewindId)).toBe('not-rewound');
  expect(await status(remove())).toBe(204);
});

it('says that it did not go back only where its storage shows it, and closes where the note was lost', async () => {
  const i = await issuer(false);
  const { calls, restart } = await provider(i);
  const pointId = await point(i, 'staff');
  const { restore } = calls;
  const late = { ...at(i), rewindId: ulid(), pointId, undoId: await point(i, 'undo') };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(await settled(i, late.rewindId)).toBe('not-rewound');
  expect(await objectOf(i).rewindStart(late)).toMatchObject({ ok: false, status: 409 });
  expect(await state(i)).toBe('open');

  calls.restore = async () => {};
  const never = await goBack(i, pointId);
  await restart();
  expect(await settled(i, never.rewindId)).toBe('not-rewound');
  expect(await state(i)).toBe('open');

  calls.restore = restore;
  const { rewindId } = await goBack(i, pointId);
  await restart(NOTE);
  expect(await settled(i, rewindId)).toBe('rewound');
  await evictDurableObject(objectOf(i));
  expect(await state(i)).toBe('rewound');
  expect(await end(i)).toMatchObject({ rewindIds: [rewindId] });
});

it('opens by itself where a point was cut off, and stays closed while its keeper does not answer', async () => {
  const i = await issuer(false);
  await provider(i);
  await runInDurableObject(objectOf(i), (_o, { storage }) => { storage.kv.put(NOTE, { pointId: ulid() }); });
  await evictDurableObject(objectOf(i));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await runInDurableObject(objectOf(i), async (object, ctx) => {
    const keeper = vi.spyOn(object as unknown as { keeper(): unknown }, 'keeper').mockReturnValue({ keeperCall: async () => { throw new Error('away'); } });
    const asked = () => status(object.fetch(new Request(`${ORIGIN}/api/auth/get-session`)));
    expect(await asked()).toBe(503);
    await object.alarm();
    expect(await ctx.storage.getAlarm()).toBeGreaterThan(Date.now());
    keeper.mockRestore();
    expect(await asked()).toBe(200);
    expect(ctx.storage.kv.get(NOTE)).toBeUndefined();
  });
});

it('records a point before a start that changes its tables, and once a day', async () => {
  const i = await issuer(false);
  const { calls } = await provider(i);
  await runInDurableObject(objectOf(i), (_o, { storage }) => {
    storage.kv.delete('rewind:points');
    storage.kv.put('rewind:schema', 'an older release');
  });
  await evictDurableObject(objectOf(i));
  const reasons = async () => (await ok(objectOf(i).rewindState(at(i)))).points.map((p) => p.reason);
  await session(i, '');
  await session(i, '');
  expect(await reasons()).toEqual(['schema']);
  await runInDurableObject(objectOf(i), (_o, { storage }) => {
    const [kept] = storage.kv.get<{ takenAt: string }[]>('rewind:points')!;
    storage.kv.put('rewind:points', [{ ...kept, takenAt: new Date(Date.now() - 25 * 3_600_000).toISOString() }]);
  });
  await evictDurableObject(objectOf(i));
  await session(i, '');
  await session(i, '');
  await vi.waitFor(async () => expect(await reasons()).toEqual(['daily', 'schema']));

  // A provider that fails does not keep the issuer from starting.
  calls.current = async () => { throw new Error('later'); };
  await runInDurableObject(objectOf(i), (_o, { storage }) => { storage.kv.put('rewind:schema', 'an older release'); });
  await evictDurableObject(objectOf(i));
  expect(await session(i, '')).toBe(200);
});

it('takes no point with its people in partitions', async () => {
  const i = await issuer(true);
  await provider(i);
  expect(await objectOf(i).rewindPoint({ ...at(i), reason: 'staff' })).toMatchObject({ ok: false, status: 409 });
});

it('wipes its keeper with itself', async () => {
  const i = await issuer(false);
  await provider(i);
  await point(i, 'undo');
  const keeper = env.AUTH_PARTITION.get(env.AUTH_PARTITION.idFromName(keeperName(i.stub.id.toString())));
  expect(await keeper.keeperCall('undoPoints', [])).toHaveLength(1);
  await objectOf(i).destroyStorage();
  expect(await keeper.keeperCall('undoPoints', [])).toEqual([]);
});
