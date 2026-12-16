import { expect, it } from 'vitest';
import { dataSubjectId, permissionKey, z, type ExportedEvent, type PositionedPage, type ScopeId, type TenantId, type WithheldImport } from '@substrat-run/contracts';
import { assertAllowed, ulid, type OperationContext, type OperationHandler } from '@substrat-run/kernel';

// A copy of an entity in another app (K-75), in the two fixture apps of the cross-vertical suite:
// the CRM offers its accounts, and the board-room app keeps a copy of them. The copy is written as
// `apps/docs/concepts/cross-vertical.md` tells an app to write one.

const ENTITY = 'account';
export const ACCOUNT_EVENTS = [
  'crm.account-created',
  'crm.account-renamed',
  'crm.account-deleted',
  'crm.account-merged', // on the one that goes
  'crm.account-absorbed', // on the one that stays
] as const;

// -- the offering side --------------------------------------------------------

export const ACCOUNTS_SQL = 'CREATE TABLE crm_accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL);';
export const ACCOUNT_LIST = { entityType: ENTITY, sortable: ['id'], table: 'crm_accounts', idColumn: 'id' };

type AccountRow = { id: string; name: string };
type AccountPage = PositionedPage<AccountRow>;
type AccountChange =
  | { do: 'create'; id: string }
  | { do: 'delete'; id: string }
  | { do: 'rename'; id: string; name: string; person?: string }
  | { do: 'merge'; id: string; into: string };

/** One change to one account. A rename naming a `person` is an event about them, so it is withheld. */
const change = (async (ctx: OperationContext, input: AccountChange) => {
  assertAllowed(await ctx.check(permissionKey.parse('customer:write')));
  const emit = (type: (typeof ACCOUNT_EVENTS)[number], id: string, payload: object, person?: string) => {
    const event = { type, schemaVersion: 1, entity: { entityType: ENTITY, entityId: id }, payload: { id, ...payload } };
    if (person) ctx.emit({ ...event, piiClass: 'direct', subjectId: dataSubjectId.parse(person) });
    else ctx.emit({ ...event, piiClass: 'none' });
  };
  const { id } = input;
  if (input.do === 'create') {
    ctx.sql.exec('INSERT INTO crm_accounts (id, name) VALUES (?, ?)', [id, `${id}0`]);
    emit('crm.account-created', id, { name: `${id}0` });
  } else if (input.do === 'rename') {
    ctx.sql.exec('UPDATE crm_accounts SET name = ? WHERE id = ?', [input.name, id]);
    emit('crm.account-renamed', id, { name: input.name }, input.person);
  } else if (input.do === 'delete') {
    ctx.sql.exec('DELETE FROM crm_accounts WHERE id = ?', [id]);
    emit('crm.account-deleted', id, {});
  } else {
    const stays = ctx.sql.query<AccountRow>('SELECT id, name FROM crm_accounts WHERE id = ?', [input.into])[0]!;
    ctx.sql.exec('DELETE FROM crm_accounts WHERE id = ?', [id]);
    emit('crm.account-merged', id, { into: input.into });
    emit('crm.account-absorbed', input.into, { name: stays.name, from: id });
  }
}) as OperationHandler<never, unknown>;

/** The list a copy starts from. */
const list = (async (ctx: OperationContext, input: { cursor?: string }) => {
  assertAllowed(await ctx.check(permissionKey.parse('customer:write')));
  return ctx.page<AccountRow>(ENTITY, { ...input, sort: 'id', limit: 3, position: true });
}) as OperationHandler<never, unknown>;

export const accountOperations = { 'crm/change-account': change, 'crm/list-accounts': list };

// -- the app that keeps a copy ------------------------------------------------

// `as_of`: the id of the newest event the row already shows. `seen`: the newest number it shows, the
// event's or, for a row read from the list, the page's (`rowSequences`). `board_rereads`: the accounts
// something is missing about.
export const ACCOUNT_COPIES_SQL = `
  CREATE TABLE board_accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, as_of TEXT NOT NULL, seen INTEGER);
  CREATE TABLE board_rereads (id TEXT PRIMARY KEY);
`;

const UNTAKEABLE = 'untakeable';

const takeEvent = async (ctx: OperationContext, event: ExportedEvent) => {
  assertAllowed(await ctx.check(permissionKey.parse('association:sync')));
  const id = event.entity.entityId;
  const held = ctx.sql.query<{ as_of: string; seen: number | null }>('SELECT as_of, seen FROM board_accounts WHERE id = ?', [id])[0];
  if (held && event.id <= held.as_of) return; // the row already shows it
  const number = event.sequence?.number;
  if (held?.seen != null && number !== undefined && number <= held.seen) return; // shown, by its number
  const previous = event.sequence?.previous ?? null;
  if (previous !== null && (!held || (held.seen !== null && held.seen < previous))) {
    ctx.sql.exec('INSERT OR IGNORE INTO board_rereads (id) VALUES (?)', [id]);
    return;
  }
  if (event.type === 'crm.account-deleted' || event.type === 'crm.account-merged') {
    ctx.sql.exec('DELETE FROM board_accounts WHERE id = ?', [id]);
    return;
  }
  const { name } = z.object({ name: z.string() }).parse(event.payload);
  // A rename the copy cannot take: its delivery is dead-lettered, so the copy loses it.
  if (name === UNTAKEABLE) throw new Error('the board cannot take this name');
  ctx.sql.exec('INSERT OR REPLACE INTO board_accounts (id, name, as_of, seen) VALUES (?, ?, ?, ?)', [
    id, name, event.id, event.sequence?.number ?? null,
  ]);
};

export const accountImports = Object.fromEntries(ACCOUNT_EVENTS.map((type) => [type, takeEvent]));

/** Something about an account was withheld (#4511): unless the row already shows past it, read it again. */
export const accountWithheld = async (ctx: OperationContext, event: WithheldImport) => {
  assertAllowed(await ctx.check(permissionKey.parse('association:sync')));
  if (event.entity.entityType !== ENTITY) return;
  const id = event.entity.entityId;
  const held = ctx.sql.query<{ as_of: string }>('SELECT as_of FROM board_accounts WHERE id = ?', [id])[0];
  if (held && event.id <= held.as_of) return;
  ctx.sql.exec('INSERT OR IGNORE INTO board_rereads (id) VALUES (?)', [id]);
};

/** Rows read from the offering app: a page of the start, or the accounts read again after a loss. */
const takeRows = (async (
  ctx: OperationContext,
  input: { rows: AccountRow[]; rowSequences: number[]; asOf: string; reread?: string[] },
) => {
  assertAllowed(await ctx.check(permissionKey.parse('association:read')));
  for (const id of input.reread ?? []) {
    ctx.sql.exec('DELETE FROM board_accounts WHERE id = ?', [id]);
    ctx.sql.exec('DELETE FROM board_rereads WHERE id = ?', [id]);
  }
  input.rows.forEach((r, i) => {
    ctx.sql.exec('INSERT OR IGNORE INTO board_accounts (id, name, as_of, seen) VALUES (?, ?, ?, ?)', [
      r.id, r.name, input.asOf, input.rowSequences[i] ?? null,
    ]);
  });
}) as OperationHandler<never, unknown>;

const readCopy = (async (ctx: OperationContext) => {
  assertAllowed(await ctx.check(permissionKey.parse('association:read')));
  return {
    accounts: ctx.sql.query<AccountRow>('SELECT id, name FROM board_accounts ORDER BY id'),
    rereads: ctx.sql.query<{ id: string }>('SELECT id FROM board_rereads ORDER BY id').map((r) => r.id),
  };
}) as OperationHandler<never, unknown>;

export const accountCopyOperations = { 'board/take-accounts': takeRows, 'board/accounts': readCopy };

// -- the cases ----------------------------------------------------------------

export interface EntityCopyWorld {
  /** A tenant with both apps installed. */
  installed(): Promise<{ t: TenantId; crm: ScopeId; board: ScopeId }>;
  crm(t: TenantId, s: ScopeId, operation: string, input: unknown): Promise<unknown>;
  board(t: TenantId, s: ScopeId, operation: string, input: unknown): Promise<unknown>;
  /** One pass over the tenant's events. */
  deliver(): Promise<void>;
  /** Every event of the edge again, its handlers included. */
  replay(t: TenantId, board: ScopeId): Promise<unknown>;
  /** Erase a person in the CRM. */
  erase(t: TenantId, crm: ScopeId, person: string): Promise<unknown>;
}

export function entityCopyCases(world: EntityCopyWorld): void {
  const open = async () => {
    const { t, crm, board } = await world.installed();
    const page = (cursor?: string) => world.crm(t, crm, 'crm/list-accounts', { cursor }) as Promise<AccountPage>;
    return {
      t, crm, board, page,
      change: (c: AccountChange) => world.crm(t, crm, 'crm/change-account', c),
      // The rows travel as the answer of the board's call to the CRM would.
      take: (input: object) => world.board(t, board, 'board/take-accounts', input),
      copy: () => world.board(t, board, 'board/accounts', undefined) as Promise<{ accounts: AccountRow[]; rereads: string[] }>,
      truth: async () => {
        const rows: AccountRow[] = [];
        for (let p = await page(); ; p = await page(p.nextCursor)) {
          rows.push(...p.entries);
          if (p.nextCursor === null) return rows;
        }
      },
    };
  };

  it('a copy started from a list being written to ends equal to its source, and so does one sent everything twice (K-75)', async () => {
    const { t, board, page, change, take, copy, truth } = await open();
    for (const id of ['a', 'c', 'd', 'e', 'f', 'g', 'h']) await change({ do: 'create', id });
    await change({ do: 'rename', id: 'c', name: 'c1' });

    const first = await page();
    const asOf = first.position!;
    await take({ rows: first.entries, rowSequences: first.rowSequences, asOf });
    // Behind the walk and ahead of it: renamed, created on both sides, deleted, and merged into a listed one.
    await change({ do: 'rename', id: 'a', name: 'a1' });
    await change({ do: 'rename', id: 'e', name: 'e1' });
    await change({ do: 'create', id: 'b' });
    await change({ do: 'create', id: 'z' });
    await change({ do: 'delete', id: 'd' });
    await change({ do: 'delete', id: 'f' });
    await change({ do: 'merge', id: 'h', into: 'c' });
    for (let cursor = first.nextCursor; cursor !== null; ) {
      const next = await page(cursor);
      await take({ rows: next.entries, rowSequences: next.rowSequences, asOf });
      cursor = next.nextCursor;
    }
    await change({ do: 'rename', id: 'z', name: 'z1' });

    // The walk alone is wrong, which is what the events from its first page's position are for.
    expect((await copy()).accounts).not.toEqual(await truth());
    const whole = { accounts: await truth(), rereads: [] };
    expect(whole.accounts).toEqual(
      ['a1', 'b0', 'c1', 'e1', 'g0', 'z1'].map((name) => ({ id: name[0], name })),
    );
    await world.deliver();
    expect(await copy()).toEqual(whole);

    await world.replay(t, board);
    await world.deliver();
    expect(await copy()).toEqual(whole);
  });

  it('an event that never arrives holds the next one back, and the account is read again (K-75)', async () => {
    const { t, crm, board, change, page, take, copy, truth } = await open();
    const person = ulid();
    await change({ do: 'create', id: 'a' });
    await change({ do: 'create', id: 'b' });
    await world.deliver();

    // An event about a person is withheld, and their erasure leaves its number in place.
    await change({ do: 'rename', id: 'a', name: 'a person', person });
    await change({ do: 'rename', id: 'a', name: 'a2' });
    await change({ do: 'rename', id: 'b', name: 'b1' });
    await world.erase(t, crm, person);
    await world.deliver();
    // `a` is as it was and is owed a read. `b` lost nothing and goes on.
    expect(await copy()).toEqual({ accounts: [{ id: 'a', name: 'a0' }, { id: 'b', name: 'b1' }], rereads: ['a'] });

    const again = await page();
    await take({ rows: again.entries, rowSequences: again.rowSequences, asOf: again.position, reread: ['a'] });
    expect(await copy()).toEqual({ accounts: await truth(), rereads: [] });

    // Read again, the row goes on from the events that follow.
    await change({ do: 'rename', id: 'a', name: 'a3' });
    await world.deliver();
    const whole = { accounts: [{ id: 'a', name: 'a3' }, { id: 'b', name: 'b1' }], rereads: [] };
    expect(await copy()).toEqual(whole);
    // Sent again from the start, hole and all, it shows what it already showed and owes no read.
    await world.replay(t, board);
    await world.deliver();
    expect(await copy()).toEqual(whole);
  });

  it('a withheld event with none after it is heard of, and the account is read again (K-75, #4511)', async () => {
    const { change, page, take, copy, truth } = await open();
    await change({ do: 'create', id: 'a' });
    await world.deliver();
    // The last event about `a` is about a person, so it is withheld, and no later event says it was.
    await change({ do: 'rename', id: 'a', name: 'a person', person: ulid() });
    await world.deliver();
    expect(await copy()).toEqual({ accounts: [{ id: 'a', name: 'a0' }], rereads: ['a'] });

    const again = await page();
    await take({ rows: again.entries, rowSequences: again.rowSequences, asOf: again.position, reread: ['a'] });
    expect(await copy()).toEqual({ accounts: await truth(), rereads: [] });
  });

  it('an event lost between the list and the first event after it is heard of (K-75, #4511)', async () => {
    const { change, page, take, copy } = await open();
    await change({ do: 'create', id: 'a' });
    await change({ do: 'rename', id: 'a', name: 'a1' });
    const first = await page();
    await take({ rows: first.entries, rowSequences: first.rowSequences, asOf: first.position });
    // The first rename after the read is lost here; the next is the first event the copy takes about `a`.
    await change({ do: 'rename', id: 'a', name: UNTAKEABLE });
    await change({ do: 'rename', id: 'a', name: 'a3' });
    await world.deliver();
    expect(await copy()).toEqual({ accounts: [{ id: 'a', name: 'a1' }], rereads: ['a'] });
  });
}
