/**
 * The live filter (#4361 row 6, RFC live-client §4 and §5), on the scope object itself: which tables a
 * write could change, what a read used and the mark it earned, and the run that compares a read with
 * the token the page holds. No socket yet; `checkWatched` is the object's own, so it is reached in the
 * object.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { permissionKey, platformActorId, principalId, scopeId as scopeIdOf, tenantId as tenantIdOf, type ScopeId } from '@substrat-run/contracts';
import { EVERY_TABLE, WriteNotes, stillClean, ulid, webCryptoSecretBox, type TableSet, type TogetherRead } from '@substrat-run/kernel';
import { readTogetherMod } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from './test-host.js';
import type { WatchedCheck } from '@substrat-run/kernel';

const staff = platformActorId.parse(ulid());
const t = tenantIdOf.parse(ulid());
const alice = principalId.parse(ulid());
const READ_TOGETHER_USE = permissionKey.parse('together:use');

type Inside = {
  checkWatched(...args: unknown[]): Promise<{ checked: WatchedCheck[] } | { failure: unknown }>;
  revision: { startNotes(): WriteNotes; revisionNow(): number; transaction<T>(run: () => Promise<T>): Promise<T> };
  sql: SqlStorage;
};

let host: CloudflareScopeHost;

beforeAll(async () => {
  host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  host.registerModule(readTogetherMod);
  await host.admin.createTenant(staff, { id: t, slug: 'live-filter', name: 'Live filter' });
  await host.admin.grantEntitlement(staff, t, 'together');
  await host.admin.defineRole(staff, t, { key: 'reader', permissions: [READ_TOGETHER_USE], source: 'vertical' });
  await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: t, scopeId: null } });
});

const freshScope = async (): Promise<ScopeId> => {
  const s = scopeIdOf.parse(ulid());
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'together-vertical' });
  await host.admin.activateScope(staff, t, s);
  return s;
};

const inside = <T>(s: ScopeId, fn: (scope: Inside, sql: SqlStorage) => Promise<T> | T): Promise<T> =>
  runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (instance, state) => fn(instance as unknown as Inside, state.storage.sql));

const check = async (s: ScopeId, reads: TogetherRead[], watch?: { clock?: string; stopOutside?: boolean }) => {
  const out = await inside(s, (scope) => scope.checkWatched(alice, t, s, reads, {}, watch, undefined, null, undefined, undefined));
  if (!('checked' in out)) throw new Error(`checkWatched failed: ${JSON.stringify(out)}`);
  return Object.fromEntries(out.checked.map((c) => [c.id, c])) as Record<string, WatchedCheck>;
};

const named = (tables: TableSet) => (tables === EVERY_TABLE ? tables : [...tables]);
const read = (id: string, operation: string, extra?: Partial<TogetherRead>): TogetherRead => ({ id, operation, ...extra });

describe('a watched read, run as the person and compared with the token the page holds', () => {
  it('records the tables each read used and gives it the mark its run earned', async () => {
    const s = await freshScope();
    await (await host.getScope(alice, t, s)).invoke('together/add', { first: 0, count: 3 });
    const first = await check(s, [
      read('count', 'together/count', { input: { label: 'c' } }),
      read('list', 'together/list', { input: { limit: 2 }, pages: 2 }),
      read('clock', 'together/clock'),
      read('no', 'together/refused'),
      read('shuffled', 'together/shuffled'),
      read('noted', 'together/noted'),
    ]);
    expect(first['count']).toMatchObject({ kind: 'answer', mark: 'full', changed: true, token: expect.any(String) });
    expect(named(first['count']!.tables)).toContain('together_notes');
    expect(first['list']).toMatchObject({ kind: 'answer', mark: 'full' });
    expect(first['clock']).toMatchObject({ kind: 'answer', mark: 'partly' });
    // The check asked the directory: something outside the scope can change it.
    expect(first['no']).toMatchObject({ kind: 'refusal', mark: 'partly', token: expect.any(String) });
    expect(first['shuffled']).toMatchObject({ kind: 'answer', mark: 'poll' });
    expect(first['noted']).toMatchObject({ kind: 'alone', mark: 'poll', token: null, changed: false });

    // The page holds those answers now: nothing changed, the refusal included.
    const have = (id: string) => ({ have: first[id]!.token! });
    const again = await check(s, [read('count', 'together/count', { input: { label: 'c' }, ...have('count') }), read('no', 'together/refused', have('no'))]);
    expect([again['count']!.changed, again['no']!.changed]).toEqual([false, false]);

    await (await host.getScope(alice, t, s)).invoke('together/add', { first: 3, count: 1 });
    const after = await check(s, [read('count', 'together/count', { input: { label: 'c' }, ...have('count') })]);
    expect(after['count']).toMatchObject({ changed: true, mark: 'full' });
  });

  it('stops a run before it reaches the directory, as a pass on a commit does, and holds the clock it is given', async () => {
    const s = await freshScope();
    const clock = '2026-01-01T00:00:00.000Z';
    const stopped = await check(s, [read('no', 'together/refused'), read('clock', 'together/clock')], { clock, stopOutside: true });
    expect(stopped['no']).toMatchObject({ kind: 'stopped', mark: 'partly', token: null, changed: false });
    const held = await check(s, [read('clock', 'together/clock', { have: stopped['clock']!.token! })], { clock });
    expect(held['clock']).toMatchObject({ changed: false, mark: 'partly' });
  });

  it('reads its own grant tables once the scope checks locally, and a grant that expires later makes it partly', async () => {
    const s = await freshScope();
    await inside(s, (_scope, sql) => {
      sql.exec(`INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES ('permission_source', 'local')`);
    });
    const local = await check(s, [read('no', 'together/refused')]);
    expect(local['no']).toMatchObject({ kind: 'refusal', mark: 'full' });
    expect(named(local['no']!.tables)).toEqual(expect.arrayContaining(['_substrat_tuples']));

    await inside(s, (_scope, sql) => {
      sql.exec(`INSERT INTO _substrat_tuples (subject, relation, object, expires_at) VALUES ('principal:someone', 'member', 'org:else', '2999-01-01T00:00:00.000Z')`);
    });
    const expiring = await check(s, [read('no', 'together/refused', { have: local['no']!.token! })]);
    expect(expiring['no']).toMatchObject({ kind: 'refusal', mark: 'partly', changed: false });
  });
});

describe('the write notes', () => {
  it('call a check clean until one of its tables is written; after a sleep only an unmoved revision does', async () => {
    const s = await freshScope();
    const { count } = await check(s, [read('count', 'together/count', { input: { label: 'c' } })]);
    const { checkedAt, tables } = count!;
    const clean = () => inside(s, (scope) => ({ clean: stillClean(checkedAt, tables, scope.revision.startNotes(), scope.revision.revisionNow()), revision: scope.revision.revisionNow() }));
    expect(await clean()).toEqual({ clean: true, revision: checkedAt.revision });
    // A write to a table the read never used moves the revision, and the notes still call it clean.
    await inside(s, (scope) => {
      scope.sql.exec(`INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES ('live-filter-test', '1')`);
    });
    const elsewhere = await clean();
    expect(elsewhere).toEqual({ clean: true, revision: checkedAt.revision + 1 });
    await (await host.getScope(alice, t, s)).invoke('together/add', { first: 0, count: 1 });
    expect((await clean()).clean).toBe(false);
    // A sleep forgets the notes: then a moved revision makes the read suspect, and an unmoved one does not.
    const woke = new WriteNotes('after-a-sleep');
    expect(stillClean(checkedAt, tables, woke, elsewhere.revision)).toBe(false);
    expect(stillClean(checkedAt, tables, woke, checkedAt.revision)).toBe(true);
  });

  it('note the revision row the bump moves, and forget a schema change a rollback took back', async () => {
    const s = await freshScope();
    const before = await inside(s, (scope) => scope.revision.startNotes().at);
    await (await host.getScope(alice, t, s)).invoke('together/add', { first: 0, count: 1 });
    expect(await inside(s, (scope) => scope.revision.startNotes().writtenSince(new Set(['_substrat_meta']), before))).toBe(true);

    const known = await inside(s, async (scope) => {
      await scope.revision.transaction(async () => {
        scope.sql.exec('CREATE TABLE gone_soon (id TEXT)');
        // A write after it judges names by a schema holding the new table.
        scope.sql.exec(`INSERT INTO gone_soon (id) VALUES ('x')`);
        throw new Error('rolled back');
      }).catch(() => undefined);
      return (scope.revision as unknown as { schema(): { tables: ReadonlySet<string> } }).schema().tables.has('gone_soon');
    });
    expect(known).toBe(false);
  });
});
