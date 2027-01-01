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
import { putDatabaseConnection } from '../../src/database-connection.js';
import { LAST_ERASED_AT, RECORDED_SINCE } from '../../src/erasure-mark.js';
import { ISSUER_CLOSED, type IssuerRewindOutcome } from '../../src/do-contract.js';
import type { KeeperRpc } from '../../src/rewind-door.js';
import { type KeeperOp, keeperName } from '../../src/rewind-keeper.js';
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

/** Make what `key` records two minutes older: a point is not used within a minute of a deletion, or of the record's start. */
const aged = (i: World, key: string) => runInDurableObject(objectOf(i), (_o, { storage }) => {
  storage.sql.exec('UPDATE config SET value = ? WHERE key = ?', new Date(Date.now() - 120_000).toISOString(), key);
});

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
  await aged(i, RECORDED_SINCE);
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

/** The keeper's calls, each made by `when`, which says what waits for what. */
const keeperOf = (object: AuthServerDO, when: (op: KeeperOp, call: () => Promise<unknown>) => Promise<unknown>) => {
  const inside = object as unknown as { keeper(): KeeperRpc };
  const real = inside.keeper();
  return vi.spyOn(inside, 'keeper').mockReturnValue({
    destroyStorage: () => real.destroyStorage(),
    keeperCall: (op, args) => when(op, () => real.keeperCall(op, args)),
  });
};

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

it('taken back again while closed, and undone from there, keeps who was shut out and which proofs were used', async () => {
  const i = await issuer(false);
  const { restart } = await provider(i);
  const { id } = await provisionBo(i, await i.signIn(ANN));
  const [first, second] = [await point(i, 'staff'), await point(i, 'staff')];
  const expires = Date.now() + 3_600_000;
  await i.inPeople((sql) => { sql.exec("UPDATE user SET banned = 1, ban_reason = 'by hand', ban_expires = ? WHERE id = ?", expires, id); });
  const proofs = (sql: SqlStorage) => sql.exec('SELECT id, expires_at FROM oauth_client_assertion').toArray();
  await runInDurableObject(objectOf(i), (_o, { storage: { sql } }) => { sql.exec("INSERT INTO oauth_client_assertion (id, expires_at) VALUES ('used', ?)", expires); });
  const one = await goBack(i, second);
  await restart();
  expect(await runInDurableObject(objectOf(i), (_o, { storage: { sql } }) => proofs(sql))).toEqual([]);
  const two = await goBack(i, first);
  await restart();
  expect(await state(i)).toBe('rewound');
  // The storage this restores carries the note of the FIRST rewind.
  const three = await goBack(i, two.undoId);
  await restart();
  expect(await state(i)).toBe('rewound');
  await runInDurableObject(objectOf(i), async (object, { storage }) => {
    await storage.deleteAlarm();
    await object.alarm();
    expect(await storage.getAlarm()).toBeNull();
  });
  expect(await end(i)).toMatchObject({ rewindIds: [one.rewindId, two.rewindId, three.rewindId], shutOutAgain: 1 });
  expect(await person(i, id)).toMatchObject({ banned: 1, ban_expires: expires });
  expect(await runInDurableObject(objectOf(i), (_o, { storage: { sql } }) => proofs(sql))).toEqual([{ id: 'used', expires_at: expires }]);
});

it('takes away again the administrators and clients that were gone, but for those staff name', async () => {
  const i = await issuer(false);
  const { restart } = await provider(i);
  const { id: bo } = await provisionBo(i, await i.signIn(ANN));
  const [paused, off, removed, both, byHand, resumed] = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map(async (n) => (await i.platformApp(`${n}.example.com`)).clientId));
  const run = (statement: string, ...values: unknown[]) => i.inPeople((sql) => sql.exec(statement, ...values).toArray());
  const role = async (id: string) => (await run('SELECT role FROM user WHERE id = ?', id))[0]![0]!.role;
  const disabled = async (id: string) => (await run('SELECT coalesce(disabled, 0) AS off FROM oauth_client WHERE client_id = ?', id))[0]![0]!.off;
  for (const id of [paused, both, byHand, resumed]) await run('INSERT INTO managed_client (app_scope_id, app_tenant_id, client_id) VALUES (?, ?, ?)', ulid(), ulid(), id);
  /** The platform's pause of a client, with what it saves of it. */
  const pause = async (id: string | undefined, saved: number | null) => {
    await run('UPDATE managed_client SET paused_disabled_before = ? WHERE client_id = ?', saved, id);
    await run('UPDATE oauth_client SET disabled = 1 WHERE client_id = ?', id);
  };
  await pause(byHand, 0);
  await pause(resumed, 0);
  await run("UPDATE user SET role = 'admin,user' WHERE id = ?", bo);
  const good = await point(i, 'staff');
  await run("UPDATE user SET role = 'user' WHERE id = ?", bo);
  await pause(paused, 0);
  await pause(both, 1);
  await pause(byHand, null);
  await run('UPDATE managed_client SET paused_disabled_before = NULL WHERE client_id = ?', resumed);
  await run('UPDATE oauth_client SET disabled = 0 WHERE client_id = ?', resumed);
  await run('UPDATE oauth_client SET disabled = 1 WHERE client_id = ?', off);
  await run('DELETE FROM oauth_client WHERE client_id = ?', removed);
  const { undoId } = await goBack(i, good);
  await expect(async () => run('UPDATE oauth_client SET disabled = 1')).rejects.toThrow('being taken back');
  await restart();

  const back = (await ok(objectOf(i).rewindState(at(i)))).returned!;
  expect(back.administrators).toEqual([bo]);
  expect(back.clients.map((c) => c.clientId).sort()).toEqual([paused, off, removed, both].sort());
  await waited(i);
  expect(await objectOf(i).rewindEnd({ ...at(i), keep: { administrators: ['nobody'], clients: [] } })).toMatchObject({ ok: false, status: 409 });
  // Two at once are one end, and the second is told of it.
  let lists = 0;
  let release = () => {};
  const bothHaveLists = new Promise<void>((resolve) => { release = resolve; });
  const [second, report] = await runInDurableObject(objectOf(i), async (object) => {
    const keeper = keeperOf(object, async (op, call) => {
      const out = await call();
      if (op === 'forEnd') {
        if (++lists === 2) release();
        await bothHaveLists;
      }
      return out;
    });
    const ends = await Promise.all([
      ok(object.rewindEnd(at(i))),
      // Goes on first, since it is the one the other waited for.
      ok(object.rewindEnd({ ...at(i), keep: { administrators: [], clients: [off!] } })),
    ]);
    keeper.mockRestore();
    return ends;
  });
  expect(second).toEqual(report);
  expect(report).toMatchObject({ administratorsRemoved: [bo], administratorsLost: [], clientsLost: [resumed], kept: { administrators: [], clients: [off] } });
  expect([...report.clientsStopped].sort()).toEqual([paused, removed, both].sort());
  expect([await role(bo), await disabled(paused!), await disabled(off!), await disabled(removed!)]).toEqual(['user', 1, 0, 1]);
  // Each pause saves what it saved just before, so the platform's own resume turns on what was on, and no other.
  const marks = (await run('SELECT client_id AS id, paused_disabled_before AS p FROM managed_client'))[0]!;
  expect(Object.fromEntries(marks.map((m) => [String(m.id), m.p]))).toEqual({ [paused!]: 0, [both!]: 1, [byHand!]: null, [resumed!]: 0 });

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

it('clears a password that was changed, removes an account that was unlinked, and shuts out whose address is an older one', async () => {
  const i = await issuer(false);
  const { restart } = await provider(i);
  const run = (statement: string, ...values: unknown[]) => i.inPeople((sql) => sql.exec(statement, ...values).toArray()).then((all) => all[0]!);
  const join = async (name: string) => {
    const who = { email: `${name}@reset.test`, password: `${name}-first-password` };
    expect(await status(i.post('/sign-up/email', { ...who, name }))).toBe(200);
    const id = String((await run('SELECT id FROM user WHERE email = ?', who.email))[0]!.id);
    await run("INSERT INTO account (id, account_id, provider_id, user_id, updated_at) VALUES (?, ?, 'github', ?, 1)", `${name}-github`, name, id);
    return { ...who, id };
  };
  const [same, leaked, moved] = [await join('same'), await join('leaked'), await join('moved')];
  const github = async () => (await run("SELECT id FROM account WHERE provider_id = 'github' ORDER BY id")).map((r) => r.id);
  const [first, second] = [await point(i, 'staff'), await point(i, 'staff')];

  expect(await status(i.post('/change-password', { currentPassword: leaked.password, newPassword: 'leaked-second-password' }, await i.signIn(leaked)))).toBe(200);
  await run("DELETE FROM account WHERE id = 'leaked-github'");
  await run("UPDATE user SET email = 'elsewhere@reset.test' WHERE id = ?", moved.id);
  // Twice before the end: what was so before the first is what counts, addresses too.
  await goBack(i, second);
  await expect(async () => run("UPDATE account SET password = 'x'")).rejects.toThrow('being taken back');
  await expect(async () => run('DELETE FROM account')).rejects.toThrow('being taken back');
  await expect(async () => run("UPDATE user SET email = id || '@x.test'")).rejects.toThrow('being taken back');
  await restart();
  const { undoId } = await goBack(i, first);
  await restart();
  expect((await ok(objectOf(i).rewindState(at(i)))).returned).toEqual({ administrators: [], clients: [], passwords: [leaked.id], addresses: [moved.id], accounts: 1 });
  expect(await end(i)).toMatchObject({ passwordsCleared: [leaked.id], shutOutForAddress: [moved.id], accountsRemoved: 1, shutOutAgain: 0 });

  expect(await github()).toEqual(['moved-github', 'same-github']);
  expect(await signInStatus(i, same)).toBe(200);
  expect(await signInStatus(i, leaked)).toBe(401);
  expect(await signInStatus(i, moved)).not.toBe(200);
  expect(await status(i.post('/request-password-reset', { email: leaked.email, redirectTo: '/reset-password' }))).toBe(200);
  const [token] = await run("SELECT substr(identifier, 16) AS value FROM verification WHERE identifier LIKE 'reset-password:%'");
  expect(await status(i.post('/reset-password', { token: token!.value, newPassword: 'leaked-third-password' }))).toBe(200);
  expect(await signInStatus(i, { ...leaked, password: 'leaked-third-password' })).toBe(200);

  // Somebody who signed up on the other side of the undo keeps what is theirs, unless they were shut out on this one.
  const [late, again] = [await join('late'), await join('again')];
  const { undoId: withLate } = await goBack(i, undoId);
  await restart();
  await end(i);
  await run('UPDATE user SET banned = 1 WHERE id = ?', (await join('again')).id);
  await goBack(i, withLate);
  await restart();
  expect((await ok(objectOf(i).rewindState(at(i)))).returned).toMatchObject({ passwords: expect.not.arrayContaining([late.id]) });
  // Two: `moved` still is, for the address.
  expect(await end(i)).toMatchObject({ shutOutAgain: 2, shutOutByRewind: [] });
  expect(await signInStatus(i, late)).toBe(200);
  expect(await signInStatus(i, again)).not.toBe(200);
});

it('does not end where nobody could sign in to administer it, and can be undone from there', async () => {
  const i = await issuer(false);
  const { restart } = await provider(i);
  const pointId = await point(i, 'staff');
  const changed = { ...ANN, password: 'ann-second-password' };
  expect(await status(i.post('/change-password', { currentPassword: ANN.password, newPassword: changed.password }, await i.signIn(ANN)))).toBe(200);
  const { undoId } = await goBack(i, pointId);
  await restart();
  await objectOf(i).rewindState(at(i));
  await waited(i);
  expect(await objectOf(i).rewindEnd(at(i))).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('undo it instead') });
  expect(await state(i)).toBe('rewound');
  await goBack(i, undoId);
  await restart();
  expect(await end(i)).toMatchObject({ passwordsCleared: [], shutOutForAddress: [], administratorsRemoved: [] });
  await i.signIn(changed);

  // Nobody could at the point either, and somebody could just before.
  const admins = (role: string) => i.inPeople((sql) => { sql.exec('UPDATE user SET role = ?', role); });
  await admins('user');
  const nobodys = await point(i, 'staff');
  await admins('admin');
  await goBack(i, nobodys);
  await restart();
  await objectOf(i).rewindState(at(i));
  await waited(i);
  expect(await objectOf(i).rewindEnd(at(i))).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('undo it instead') });
});

// The one administrator is back with an address that is not verified yet: the password works only where the
// connection does not ask for a verified one, and elsewhere the first sign-in needs mail.
it.each([[true, 409], [false, undefined]])('an administrator back with an unverified address, verification asked for: %s', async (requireEmailVerification, refused) => {
  const i = await issuer(false);
  const { restart } = await provider(i);
  const verified = (is: number) => i.inPeople((sql) => {
    putDatabaseConnection(sql, { requireEmailVerification });
    sql.exec('UPDATE user SET email_verified = ?', is);
  });
  await verified(0);
  const pointId = await point(i, 'staff');
  await verified(1);
  await goBack(i, pointId);
  await restart();
  await objectOf(i).rewindState(at(i));
  await waited(i);
  const answer = await objectOf(i).rewindEnd(at(i));
  expect(answer).toMatchObject(refused ? { ok: false, status: refused, error: expect.stringContaining('undo it instead') } : { ok: true });
  expect(await signInStatus(i, ANN)).toBe(refused ? 503 : 200);
});

it('refuses a point from before a deletion, and one it did not record', async () => {
  const i = await issuer(false);
  await provider(i);
  const { remove } = await provisionBo(i, await i.signIn(ANN));
  const before = await point(i, 'staff');
  expect(await status(remove())).toBe(204);
  const after = await point(i, 'staff');
  // Their two clocks may be apart, so a point this close to a deletion is taken for one from before it.
  expect(await objectOf(i).rewindCheck({ ...at(i), pointId: after })).toMatchObject({ ok: false, status: 409 });
  const undoId = await point(i, 'undo');
  for (const pointId of [before, ulid()]) {
    expect(await objectOf(i).rewindStart({ ...at(i), rewindId: ulid(), pointId, undoId })).toMatchObject({ ok: false, status: 409 });
  }
  expect(await state(i)).toBe('open');
  await aged(i, LAST_ERASED_AT);
  expect(await objectOf(i).rewindCheck({ ...at(i), pointId: after })).toMatchObject({ ok: true });
  expect(await objectOf(i).rewindCheck({ ...at({ ...i, tenantId: ulid() }), pointId: after })).toMatchObject({ ok: false, status: 403 });
});

it('restarts and asks its storage when the restore answers with an error, whether it was armed or not', async () => {
  const i = await issuer(false);
  const { calls, restart, asked } = await provider(i);
  const { id, remove } = await provisionBo(i, await i.signIn(ANN));
  const pointId = await point(i, 'staff');
  await i.inPeople((sql) => { sql.exec('UPDATE user SET banned = 1 WHERE id = ?', id); });
  const { restore } = calls;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const tried = async (came: boolean) => {
    calls.restore = async (bookmark) => {
      if (came) await restore(bookmark);
      throw new Error('no answer');
    };
    const rewindId = ulid();
    expect(await objectOf(i).rewindStart({ ...at(i), rewindId, pointId, undoId: await point(i, 'undo') })).toMatchObject({ ok: false, status: 503 });
    expect(await settled(i, rewindId)).toBe('restarting');
    await restart();
    return rewindId;
  };
  expect(await settled(i, await tried(false))).toBe('not-rewound');
  expect(asked()).toBe(2);
  expect(await state(i)).toBe('open');
  const rewindId = await tried(true);
  expect(await settled(i, rewindId)).toBe('rewound');
  expect(await end(i)).toMatchObject({ rewindIds: [rewindId], shutOutAgain: 1 });
  expect(await status(remove())).not.toBe(503);
});

it.each([true, false])('says of a second rewind of a closed issuer whether it came: %s', async (came) => {
  const i = await issuer(false);
  const { calls, restart } = await provider(i);
  const one = await goBack(i, await point(i, 'staff'));
  await restart();
  expect(await state(i)).toBe('rewound');
  if (!came) calls.restore = async () => {};
  const two = await goBack(i, one.undoId);
  await restart();
  expect(await settled(i, two.rewindId)).toBe(came ? 'rewound' : 'not-rewound');
  // Closed by the first all the same: its note is in this storage, and in the one the undo restores.
  expect(await state(i)).toBe('rewound');
  expect(await settled(i, one.rewindId)).toBe('rewound');
  expect((await end(i)).rewindIds).toEqual(came ? [one.rewindId, two.rewindId] : [one.rewindId]);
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

it('does not call a rewind off that the keeper heard of while it was asked what became of it', async () => {
  const i = await issuer(false);
  const { restart } = await provider(i);
  const input = { ...at(i), rewindId: ulid(), pointId: await point(i, 'staff'), undoId: await point(i, 'undo') };
  await runInDurableObject(objectOf(i), async (object) => {
    let heard = () => {};
    const armed = new Promise<void>((resolve) => { heard = resolve; });
    const keeper = keeperOf(object, async (op, call) => {
      if (op === 'answer') await armed;
      const out = await call();
      if (op === 'arm') heard();
      return out;
    });
    const [said, start] = await Promise.all([object.rewindSettle(input), object.rewindStart(input)]);
    expect([said, start]).toMatchObject([{ ok: false, status: 503 }, { ok: true }]);
    keeper.mockRestore();
  });
  await restart();
  expect(await settled(i, input.rewindId)).toBe('rewound');
  expect(await end(i)).toMatchObject({ rewindIds: [input.rewindId] });
});

it('refuses an arm that reaches its keeper after the start gave up, also where the keeper could not be told', async () => {
  const i = await issuer(false);
  await provider(i);
  const pointId = await point(i, 'staff');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const [away, gaveUp] of [[false, 409], [true, 503]] as const) {
    const input = { ...at(i), rewindId: ulid(), pointId, undoId: await point(i, 'undo') };
    await runInDurableObject(objectOf(i), async (object) => {
      let arrives: () => Promise<unknown> = async () => {};
      const keeper = keeperOf(object, async (op, call) => {
        if (op === 'arm') arrives = call;
        if (op === 'arm' || (away && op === 'answer')) throw new Error('lost');
        return call();
      });
      expect(await object.rewindStart(input)).toMatchObject({ ok: false, status: gaveUp });
      keeper.mockRestore();
      if (away) expect(await object.rewindSettle(input)).toMatchObject({ ok: true, value: { outcome: 'not-rewound' } });
      await expect(() => arrives()).rejects.toThrow('already said');
    });
    expect(await state(i)).toBe('open');
  }
});

it('takes no note that a cut-off point left into the point that undoes a rewind', async () => {
  const i = await issuer(false);
  const { restart } = await provider(i);
  const pointId = await point(i, 'staff');
  await runInDurableObject(objectOf(i), (_o, { storage }) => { storage.kv.put(NOTE, { pointId: ulid() }); });
  await evictDurableObject(objectOf(i));
  const { undoId } = await goBack(i, pointId);
  await restart();
  await end(i);
  await goBack(i, undoId);
  await restart();
  expect(await state(i)).toBe('rewound');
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

it('wipes itself, and then its keeper', async () => {
  const i = await issuer(false);
  const { restart } = await provider(i);
  await goBack(i, await point(i, 'staff'));
  await restart();
  const keeper = env.AUTH_PARTITION.get(env.AUTH_PARTITION.idFromName(keeperName(i.stub.id.toString())));
  // Its own wipe fails: with its keeper gone it would open at the next start.
  await runInDurableObject(objectOf(i), async (object) => {
    vi.spyOn((object as unknown as { ctx: DurableObjectState }).ctx.storage, 'deleteAll').mockRejectedValue(new Error('later'));
    await expect(object.destroyStorage()).rejects.toThrow('later');
  });
  vi.restoreAllMocks();
  await evictDurableObject(objectOf(i));
  expect(await state(i)).toBe('rewound');
  // Its keeper's fails: asked again, the same object finishes.
  await runInDurableObject(objectOf(i), async (object) => {
    const away = vi.spyOn(object as unknown as { keeper(): unknown }, 'keeper').mockReturnValue({ destroyStorage: async () => { throw new Error('away'); } });
    await expect(object.destroyStorage()).rejects.toThrow('away');
    away.mockRestore();
    await object.destroyStorage();
  });
  expect(await keeper.keeperCall('undoPoints', [])).toEqual([]);
});
