/**
 * How the platform reads and writes one scope's rows in a vertical's identity store (vertical-auth's
 * `IdentityDO`: one object per tenant and script, rows by `scope_id`), for a scope that is served by
 * another script. The caller is `src/sign-in-move.ts`, and the wire is stated in `src/sign-in-records.ts`.
 *
 * Two halves, in a module of its own that stands between the platform entry and the app's entry, for a
 * bundle that binds the store and for no other:
 *
 * - {@link withIdentityCarry} extends the app's own class, under the same name, with one method. It works
 *   from the tables the object holds, not from a list of ours, so it serves every version of the store.
 * - {@link withIdentityCarryRoutes} answers `POST /internal/identity-carry/<op>` before the app sees it.
 *
 * **Only a call the control plane signed.** A route answers only when the entry verified the call's
 * envelope to the end (`wireVerifiedCallerOf`): `read` hands out addresses and the app's client secret.
 * The shared platform credential is not enough, in no wire state and whatever switch is on, and a script
 * that checks no signature records no verified caller, so there the routes answer nothing.
 *
 * **The store compares, the control plane decides.** Everything that deletes a row names what the caller
 * expects to find ({@link Expect}), judged in the transaction that writes. Anything else found is a
 * refusal and nothing is written.
 *
 * **What a digest is over**: each carried table and column by name, sorted, the rows sorted, and a column
 * that is NULL left out. So a store with one more nullable column gives the same digest, and one version
 * can compare what another wrote: change the form only with {@link DIGEST_FORM}.
 *
 * A refusal names tables, columns and counts, never a value, and nothing here writes a log line.
 *
 * Bundled by `tools/platform-entry-emit.mts`, so it imports nothing at run time but contracts'
 * zero-import `wire-signing` subpath.
 */
import { wireVerifiedCallerOf } from '@substrat-run/contracts/wire-signing';
import type { EntryWorker } from './scope-object-id.js';

/** The routes, one per {@link CarryOp}. */
export const IDENTITY_CARRY_PATH = '/internal/identity-carry/';
/** The largest set of rows read or written at once, as the characters of its canonical text. */
export const IDENTITY_CARRY_MAX_CHARS = 4 * 1024 * 1024;

/** First in every canonical text: a digest of another form never equals one of this form. */
const DIGEST_FORM = 'substrat-identity-rows/1';
/** What this store's rows of a scope are: at most one `arrived` and one `left` per scope. Ids and a digest only. */
const MARKS_TABLE = 'substrat_scope_carry';
const MARKS_DDL = `CREATE TABLE IF NOT EXISTS ${MARKS_TABLE} (scope_id TEXT NOT NULL, kind TEXT NOT NULL, move_id TEXT NOT NULL,
  digest TEXT NOT NULL, PRIMARY KEY (scope_id, kind))`;
/** Short-lived answers of the app the people come from: a missing row is asked for again. Deleted, never carried. */
const NOT_CARRIED: readonly string[] = ['person_login', 'person_call_login'];
/**
 * What goes with a person's mark in `person_erased`: what the app's erasure removes (vertical-auth's
 * `erasePerson`: their logins, unbound in `identity`, and the rows its `forget` names), and any invite to them.
 */
const PERSON_TABLES: readonly string[] = [...NOT_CARRIED, 'person_seat', 'person_profile', 'identity', 'invite'];
const ERASED_TABLE = 'person_erased';
/** The tenant's own tables, which name no scope. Any other table without one is not known here. */
const TENANT_TABLES: readonly string[] = ['config', 'session_refresh', 'ended_session'];
const ENDED_COLUMNS = ['kind', 'value', 'issuer', 'ended_at', 'recorded_at'] as const;

const ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const MOVE_ID = /^[0-9A-Za-z:_-]{1,64}$/;
const DIGEST = /^[0-9a-f]{64}$/;

export type Value = string | number | null;
export type Row = Record<string, Value>;
/** Rows by table, each with its `scope_id`. */
export type Tables = Record<string, Row[]>;
export type EndedSession = Record<(typeof ENDED_COLUMNS)[number], string>;
export interface Marks {
  arrived: { moveId: string; digest: string } | null;
  left: { moveId: string; digest: string } | null;
}

/** What the caller expects this store to hold for the scope. */
export type Expect =
  | { kind: 'none' }
  | { kind: 'arrived'; moveId: string }
  | { kind: 'left'; moveId: string; digest: string }
  | { kind: 'digest'; digest: string };

export type RefusalReason =
  | 'invalid' // the call's body
  | 'not-this-store' // the class behind the name is not vertical-auth's store
  | 'unknown-table' // rows in a table without `scope_id` that is not one of the three known ones
  | 'unsupported-value' // a value that is neither text, a number nor NULL
  | 'too-large'
  | 'unexpected' // the scope's rows here are not what the caller expects
  | 'changed' // they changed while the call ran
  | 'missing-table' // this store lacks a table a row needs
  | 'missing-column'
  | 'not-stored'; // what was written does not read back as what was sent

export type CarryAnswer = { ok: true; value: Record<string, unknown> } | { ok: false; reason: RefusalReason; detail: string };

const OPS = ['read', 'look', 'replace', 'append', 'clear'] as const;
export type CarryOp = (typeof OPS)[number];

/** The slice of a Durable Object's storage this uses. */
export interface CarryStorage {
  sql: { exec(query: string, ...params: unknown[]): Iterable<Record<string, unknown>> };
  transactionSync<T>(run: () => T): T;
}

class Refusal extends Error {
  constructor(readonly reason: RefusalReason, detail: string) {
    super(detail);
  }
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
const listed = (names: Iterable<string>) => [...names].sort().join(', ');

/** The store's tables that hold rows by scope, with their columns, and the ones that do not. */
interface Shape {
  scoped: Map<string, string[]>;
  tenant: Set<string>;
}

function shapeOf(sql: CarryStorage['sql']): Shape {
  const shape: Shape = { scoped: new Map(), tenant: new Set() };
  const unknown: string[] = [];
  const names = [...sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'")].map((r) => r['name'] as string);
  for (const name of names) {
    if (name.startsWith('sqlite_') || name.startsWith('_cf_') || name === MARKS_TABLE) continue;
    const columns = [...sql.exec('SELECT name FROM pragma_table_info(?)', name)].map((r) => r['name'] as string);
    if (columns.includes('scope_id')) shape.scoped.set(name, columns);
    else if (TENANT_TABLES.includes(name)) shape.tenant.add(name);
    else if ([...sql.exec(`SELECT 1 AS found FROM ${quoted(name)} LIMIT 1`)].length > 0) unknown.push(name);
  }
  const has = (table: string, columns: string[]) => columns.every((c) => shape.scoped.get(table)?.includes(c));
  if (!has('identity', ['sub', 'principal']) || !has('owner_of_record', ['principal'])) {
    throw new Refusal('not-this-store', 'this class does not hold the identity store: identity or owner_of_record is not there as known');
  }
  if (unknown.length > 0) throw new Refusal('unknown-table', `rows that name no scope, in tables not known here: ${listed(unknown)}`);
  return shape;
}

/** The scope's rows in every carried table that has any. */
function rowsOf(sql: CarryStorage['sql'], shape: Shape, scopeId: string): Tables {
  const tables: Tables = {};
  for (const name of shape.scoped.keys()) {
    if (NOT_CARRIED.includes(name)) continue;
    const rows = [...sql.exec(`SELECT * FROM ${quoted(name)} WHERE scope_id = ?`, scopeId)].map((r) => ({ ...r }));
    if (rows.length === 0) continue;
    for (const row of rows) {
      for (const [column, value] of Object.entries(row)) {
        if (!isValue(value)) throw new Refusal('unsupported-value', `${name}.${column} holds a value that is neither text nor a number`);
      }
    }
    tables[name] = rows as Row[];
  }
  return tables;
}

const isValue = (value: unknown): value is Value =>
  value === null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));

/** The one text of these rows, whatever order they and their columns come in. `''` when there are none. */
function canonical(tables: Tables): string {
  const parts = Object.keys(tables)
    .filter((name) => tables[name]!.length > 0)
    .sort()
    .map((name) => [
      name,
      tables[name]!
        .map((row) => JSON.stringify(Object.keys(row).filter((c) => row[c] !== null).sort().map((c) => [c, row[c]])))
        .sort(),
    ]);
  if (parts.length === 0) return '';
  const text = JSON.stringify([DIGEST_FORM, parts]);
  if (text.length > IDENTITY_CARRY_MAX_CHARS) {
    throw new Refusal('too-large', `the scope's rows are ${text.length} characters, past the ${IDENTITY_CARRY_MAX_CHARS} carried at once`);
  }
  return text;
}

async function digestOf(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function marksOf(sql: CarryStorage['sql'], scopeId: string): Marks {
  const marks: Marks = { arrived: null, left: null };
  if ([...sql.exec("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?", MARKS_TABLE)].length === 0) return marks;
  for (const row of sql.exec(`SELECT kind, move_id, digest FROM ${MARKS_TABLE} WHERE scope_id = ?`, scopeId)) {
    if (row['kind'] === 'arrived' || row['kind'] === 'left') marks[row['kind']] = { moveId: row['move_id'] as string, digest: row['digest'] as string };
  }
  return marks;
}

function mark(sql: CarryStorage['sql'], scopeId: string, kind: 'arrived' | 'left', moveId: string, digest: string): void {
  sql.exec(MARKS_DDL);
  sql.exec(
    `INSERT INTO substrat_scope_carry (scope_id, kind, move_id, digest) VALUES (?, ?, ?, ?)
     ON CONFLICT (scope_id, kind) DO UPDATE SET move_id = excluded.move_id, digest = excluded.digest`,
    scopeId, kind, moveId, digest,
  );
}

/** What a store holds for one scope, read in one go. */
interface Held {
  shape: Shape;
  rows: Tables;
  text: string;
}

function heldOf(sql: CarryStorage['sql'], scopeId: string): Held {
  const shape = shapeOf(sql);
  const rows = rowsOf(sql, shape, scopeId);
  return { shape, rows, text: canonical(rows) };
}

/** Refuse unless the scope's rows are what the caller expects. Run inside the transaction that writes. */
function assertExpected(expect: Expect, held: { text: string; digest: string }, marks: Marks): void {
  const refuse = (found: string) => {
    throw new Refusal('unexpected', `expected '${expect.kind}', found ${found}`);
  };
  if (expect.kind === 'none' && held.text !== '') refuse('rows');
  if (expect.kind === 'arrived' && marks.arrived?.moveId !== expect.moveId) refuse(marks.arrived ? 'rows of another move' : 'rows no move brought');
  if (expect.kind === 'left' && (marks.left?.moveId !== expect.moveId || marks.left.digest !== expect.digest)) {
    refuse(marks.left ? 'rows another move left' : 'rows no move left');
  }
  if ((expect.kind === 'left' || expect.kind === 'digest') && held.digest !== expect.digest) refuse('other rows');
}

function deleteScope(sql: CarryStorage['sql'], shape: Shape, scopeId: string): void {
  for (const name of shape.scoped.keys()) sql.exec(`DELETE FROM ${quoted(name)} WHERE scope_id = ?`, scopeId);
}

function endedOf(sql: CarryStorage['sql'], shape: Shape): EndedSession[] {
  if (!shape.tenant.has('ended_session')) return [];
  return [...sql.exec(`SELECT ${ENDED_COLUMNS.join(', ')} FROM ended_session`)].map((r) => ({ ...r }) as unknown as EndedSession);
}

/** Added, never replaced: the later end wins, and so does the later time it was recorded. */
function addEnded(sql: CarryStorage['sql'], shape: Shape, ended: readonly EndedSession[]): void {
  if (ended.length === 0) return;
  if (!shape.tenant.has('ended_session')) throw new Refusal('missing-table', 'this store has no table ended_session');
  for (const e of ended) {
    sql.exec(
      `INSERT INTO ended_session (${ENDED_COLUMNS.join(', ')}) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (kind, value, issuer) DO UPDATE SET
         ended_at = max(ended_at, excluded.ended_at), recorded_at = max(recorded_at, excluded.recorded_at)`,
      ...ENDED_COLUMNS.map((c) => e[c]),
    );
  }
}

/** The people marked erased in these rows. */
const erasedIn = (tables: Tables): string[] => (tables[ERASED_TABLE] ?? []).map((r) => String(r['principal']));

/**
 * What the store is to hold after a replace: every erasure mark either side has, the rows sent, and
 * nothing else about anybody marked. The marks come first, so they stand when the rows after them are
 * written and the store itself refuses a login of anybody marked.
 */
function merged(sent: Tables, held: Tables, scopeId: string): Tables {
  const erased = new Set([...erasedIn(held), ...erasedIn(sent)]);
  const next: Tables = {};
  if (erased.size > 0) next[ERASED_TABLE] = [...erased].map((principal) => ({ scope_id: scopeId, principal }));
  for (const [name, rows] of Object.entries(sent)) {
    if (name === ERASED_TABLE) continue;
    next[name] = PERSON_TABLES.includes(name) ? rows.filter((r) => !erased.has(String(r['principal']))) : rows;
  }
  // `closeSeat`'s rule, over rows: nothing comes with the move that could claim an erased owner's seat.
  const pending = next['pending_owner'] ?? [];
  if (pending.some((r) => erased.has(String(r['principal'])))) {
    next['pending_owner'] = pending.filter((r) => !erased.has(String(r['principal'])));
    delete next['owner_claim_capability'];
    if (next['owner_address']) next['owner_address'] = next['owner_address'].map((r) => ({ ...r, email: null }));
  }
  return next;
}

/** Refuse rows this store has no table or column for. A column it lacks may be NULL: then nothing is lost. */
function assertFits(shape: Shape, tables: Tables): void {
  const noTable = new Set<string>();
  const noColumn = new Set<string>();
  for (const [name, rows] of Object.entries(tables)) {
    if (rows.length === 0) continue;
    const columns = shape.scoped.get(name);
    if (!columns) {
      noTable.add(name);
      continue;
    }
    for (const row of rows) for (const c of Object.keys(row)) if (row[c] !== null && !columns.includes(c)) noColumn.add(`${name}.${c}`);
  }
  if (noTable.size > 0) throw new Refusal('missing-table', `this store has no table for rows of: ${listed(noTable)}`);
  if (noColumn.size > 0) throw new Refusal('missing-column', `this store has no column for values of: ${listed(noColumn)}`);
}

function insertAll(sql: CarryStorage['sql'], shape: Shape, tables: Tables): void {
  for (const [name, rows] of Object.entries(tables)) {
    const known = shape.scoped.get(name);
    for (const row of rows) {
      // NULL is written, not left to the column's default.
      const columns = Object.keys(row).filter((c) => known!.includes(c));
      sql.exec(
        `INSERT INTO ${quoted(name)} (${columns.map(quoted).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        ...columns.map((c) => row[c]),
      );
    }
  }
}

/** The scope's rows and all the caller needs to judge them. Holds addresses and secrets. */
async function read(storage: CarryStorage, scopeId: string): Promise<Record<string, unknown>> {
  const { shape, rows, text } = heldOf(storage.sql, scopeId);
  const ended = endedOf(storage.sql, shape);
  const marks = marksOf(storage.sql, scopeId);
  const sites = shape.scoped.has('site') ? [...storage.sql.exec('SELECT scope_id FROM site')].map((r) => r['scope_id'] as string) : [];
  return { rows, digest: await digestOf(text), empty: text === '', marks, ended, sites };
}

/** Whether the rows still have this digest. With `leaving`, and only when they do, says here that they left with that move. */
async function look(storage: CarryStorage, scopeId: string, expected: string, leaving: string | undefined): Promise<Record<string, unknown>> {
  const { text } = heldOf(storage.sql, scopeId);
  const digest = await digestOf(text);
  if (digest !== expected) return { unchanged: false, digest };
  if (leaving === undefined) return { unchanged: true, digest };
  const unchanged = storage.transactionSync(() => {
    if (heldOf(storage.sql, scopeId).text !== text) return false;
    mark(storage.sql, scopeId, 'left', leaving, digest);
    return true;
  });
  return unchanged ? { unchanged, digest } : { unchanged };
}

export interface ReplaceScope {
  scopeId: string;
  moveId: string;
  expect: Expect;
  rows: Tables;
}

/** Put these rows in the place of the scopes' own, all of them or none. */
async function replace(storage: CarryStorage, scopes: readonly ReplaceScope[], ended: readonly EndedSession[]): Promise<Record<string, unknown>> {
  const { sql } = storage;
  const plans: { scope: ReplaceScope; before: { text: string; digest: string }; next: Tables; text: string; digest: string }[] = [];
  for (const scope of scopes) {
    const held = heldOf(sql, scope.scopeId);
    const next = merged(scope.rows, held.rows, scope.scopeId);
    const text = canonical(next);
    plans.push({ scope, before: { text: held.text, digest: await digestOf(held.text) }, next, text, digest: await digestOf(text) });
  }
  storage.transactionSync(() => {
    for (const { scope, before, next, text, digest } of plans) {
      const { scopeId } = scope;
      const held = heldOf(sql, scopeId);
      // The digests were made outside the transaction, which cannot wait for one.
      if (held.text !== before.text) throw new Refusal('changed', 'the rows changed while the call ran');
      assertExpected(scope.expect, before, marksOf(sql, scopeId));
      assertFits(held.shape, next);
      deleteScope(sql, held.shape, scopeId);
      insertAll(sql, held.shape, next);
      if (canonical(rowsOf(sql, held.shape, scopeId)) !== text) throw new Refusal('not-stored', 'the rows do not read back as they were sent');
      mark(sql, scopeId, 'arrived', scope.moveId, digest);
      sql.exec(`DELETE FROM ${MARKS_TABLE} WHERE scope_id = ? AND kind = 'left'`, scopeId);
    }
    addEnded(sql, shapeOf(sql), ended);
  });
  return { scopes: plans.map((p) => ({ scopeId: p.scope.scopeId, digest: p.digest })) };
}

/**
 * An erased owner who had not claimed the seat: the pending row goes, with the claim link and the address it was
 * reserved for, so no sign-in can become them. The owner of record stays, an id, and the seat reads as claimed.
 */
function closeSeat(sql: CarryStorage['sql'], shape: Shape, scopeId: string, principal: string): void {
  if (!shape.scoped.has('pending_owner')) return;
  if ([...sql.exec('SELECT 1 AS found FROM pending_owner WHERE scope_id = ? AND principal = ?', scopeId, principal)].length === 0) return;
  sql.exec('DELETE FROM pending_owner WHERE scope_id = ?', scopeId);
  if (shape.scoped.has('owner_claim_capability')) sql.exec('DELETE FROM owner_claim_capability WHERE scope_id = ?', scopeId);
  if (shape.scoped.has('owner_address')) sql.exec('UPDATE owner_address SET email = NULL WHERE scope_id = ?', scopeId);
}

/** The logins these rows know `principal` by here. */
function loginsIn(sql: CarryStorage['sql'], shape: Shape, scopeId: string, principal: string): string[] {
  return ['identity', ...NOT_CARRIED]
    .filter((name) => shape.scoped.has(name))
    .flatMap((name) => [...sql.exec(`SELECT sub FROM ${name} WHERE scope_id = ? AND principal = ?`, scopeId, principal)].map((r) => r['sub'] as string));
}

/** Add ended sessions and erasure marks, and remove what is held about everybody marked. It can only take access away. */
function append(storage: CarryStorage, scopeId: string, ended: readonly EndedSession[], erased: readonly string[]): Record<string, unknown> {
  const { sql } = storage;
  storage.transactionSync(() => {
    const shape = shapeOf(sql);
    addEnded(sql, shape, ended);
    if (erased.length > 0 && !shape.scoped.has(ERASED_TABLE)) throw new Refusal('missing-table', `this store has no table ${ERASED_TABLE}`);
    for (const principal of erased) {
      sql.exec(`INSERT INTO person_erased (scope_id, principal) VALUES (?, ?) ON CONFLICT DO NOTHING`, scopeId, principal);
      // Read before the rows go: a refresh token is kept by login, and names neither scope nor person.
      const logins = loginsIn(sql, shape, scopeId, principal);
      for (const name of PERSON_TABLES) {
        if (shape.scoped.has(name)) sql.exec(`DELETE FROM ${name} WHERE scope_id = ? AND principal = ?`, scopeId, principal);
      }
      closeSeat(sql, shape, scopeId, principal);
      // A login still bound in another scope of this store keeps its tokens: that sign-in is not erased.
      if (shape.tenant.has('session_refresh')) {
        for (const login of logins) {
          sql.exec('DELETE FROM session_refresh WHERE sub = ? AND NOT EXISTS (SELECT 1 FROM identity WHERE sub = ?)', login, login);
        }
      }
    }
  });
  return {};
}

/**
 * Remove the scope's rows and what was said about them. `sessions`, for the tenant's last scope in this
 * script, removes the tenant's refresh tokens, its ended sessions and the key its cookies are signed with.
 * Which scope is the last is the caller's to know: rows of scopes long gone may still be here.
 */
async function clear(storage: CarryStorage, scopeId: string, expect: Expect, sessions: boolean): Promise<Record<string, unknown>> {
  const { sql } = storage;
  const { text } = heldOf(sql, scopeId);
  const before = { text, digest: await digestOf(text) };
  storage.transactionSync(() => {
    const held = heldOf(sql, scopeId);
    if (held.text !== text) throw new Refusal('changed', 'the rows changed while the call ran');
    const marks = marksOf(sql, scopeId);
    assertExpected(expect, before, marks);
    deleteScope(sql, held.shape, scopeId);
    if (marks.arrived || marks.left) sql.exec(`DELETE FROM ${MARKS_TABLE} WHERE scope_id = ?`, scopeId);
    if (!sessions) return;
    if (held.shape.tenant.has('session_refresh')) sql.exec('DELETE FROM session_refresh');
    if (held.shape.tenant.has('ended_session')) sql.exec('DELETE FROM ended_session');
    if (held.shape.tenant.has('config')) sql.exec("DELETE FROM config WHERE key = 'session_secret'");
  });
  return {};
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Refuses with the field's name, never what it held. */
function field(ok: boolean, name: string): asserts ok {
  if (!ok) throw new Refusal('invalid', `'${name}' is missing or not valid`);
}
const matching = (value: unknown, pattern: RegExp, name: string): string => {
  field(typeof value === 'string' && pattern.test(value), name);
  return value as string;
};

function expectOf(value: unknown): Expect {
  field(isRecord(value), 'expect');
  const { kind } = value;
  if (kind === 'none') return { kind };
  if (kind === 'arrived') return { kind, moveId: matching(value['moveId'], MOVE_ID, 'expect.moveId') };
  if (kind === 'left') return { kind, moveId: matching(value['moveId'], MOVE_ID, 'expect.moveId'), digest: matching(value['digest'], DIGEST, 'expect.digest') };
  field(kind === 'digest', 'expect.kind');
  return { kind: 'digest', digest: matching(value['digest'], DIGEST, 'expect.digest') };
}

function endedIn(value: unknown): EndedSession[] {
  if (value === undefined) return [];
  field(Array.isArray(value) && value.every((e) => isRecord(e) && ENDED_COLUMNS.every((c) => typeof e[c] === 'string')), 'ended');
  return value as EndedSession[];
}

function tablesOf(value: unknown, scopeId: string): Tables {
  field(isRecord(value), 'rows');
  for (const [name, rows] of Object.entries(value)) {
    field(name !== MARKS_TABLE && !NOT_CARRIED.includes(name) && !TENANT_TABLES.includes(name), 'rows');
    field(Array.isArray(rows) && rows.every((r) => isRecord(r) && r['scope_id'] === scopeId && Object.values(r).every(isValue)), 'rows');
  }
  return value as Tables;
}

function scopesOf(value: unknown): ReplaceScope[] {
  field(Array.isArray(value) && value.length > 0, 'scopes');
  const scopes = value.map((s: unknown) => {
    field(isRecord(s), 'scopes');
    const scopeId = matching(s['scopeId'], ID, 'scopeId');
    return { scopeId, moveId: matching(s['moveId'], MOVE_ID, 'moveId'), expect: expectOf(s['expect']), rows: tablesOf(s['rows'], scopeId) };
  });
  field(new Set(scopes.map((s) => s.scopeId)).size === scopes.length, 'scopes');
  return scopes;
}

/** One call on the store. Every refusal is an answer; whatever else is thrown is the store's own failure. */
export async function identityCarry(storage: CarryStorage, op: CarryOp, input: unknown): Promise<CarryAnswer> {
  try {
    field(isRecord(input), 'body');
    const scope = () => matching(input['scopeId'], ID, 'scopeId');
    const run = async (): Promise<Record<string, unknown>> => {
      switch (op) {
        case 'read':
          return read(storage, scope());
        case 'look': {
          const leaving = input['leaving'] === undefined ? undefined : matching(input['leaving'], MOVE_ID, 'leaving');
          return look(storage, scope(), matching(input['digest'], DIGEST, 'digest'), leaving);
        }
        case 'replace':
          return replace(storage, scopesOf(input['scopes']), endedIn(input['ended']));
        case 'append': {
          const erased = input['erased'] ?? [];
          field(Array.isArray(erased) && erased.every((p) => typeof p === 'string' && p !== ''), 'erased');
          return append(storage, scope(), endedIn(input['ended']), erased as string[]);
        }
        case 'clear': {
          const sessions = input['sessions'] ?? false;
          field(typeof sessions === 'boolean', 'sessions');
          return clear(storage, scope(), expectOf(input['expect']), sessions);
        }
      }
    };
    return { ok: true, value: await run() };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.reason, detail: error.message };
    throw error;
  }
}

/** The method the routes call on the store's stub. */
const METHOD = 'substratIdentityCarry';

type StoreClass = new (...args: never[]) => object;

/**
 * The app's identity store class with the platform's method. A subclass under the same export name is the
 * same class to the runtime: the same namespace, the same objects and what they hold. What the bundle
 * exports under the name is handed back as it is when it is no class.
 */
export function withIdentityCarry<C>(base: C): C {
  if (typeof base !== 'function') return base;
  return class extends (base as unknown as StoreClass) {
    async [METHOD](op: CarryOp, input: unknown): Promise<CarryAnswer> {
      const storage = (this as unknown as { ctx?: { storage?: CarryStorage } }).ctx?.storage;
      if (typeof storage?.sql?.exec !== 'function') return { ok: false, reason: 'not-this-store', detail: 'this class holds no SQLite store' };
      return identityCarry(storage, op, input);
    }
  } as unknown as C;
}

interface StoreNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { [METHOD](op: CarryOp, input: unknown): Promise<CarryAnswer> };
}

const STATUS: Partial<Record<RefusalReason, number>> = { invalid: 400, 'too-large': 413 };
const TITLES: Record<number, string> = { 400: 'Bad request', 403: 'Forbidden', 405: 'Method not allowed', 409: 'Conflict', 413: 'Content too large', 500: 'Internal server error' };

function problem(status: number, reason: string, detail: string): Response {
  return new Response(JSON.stringify({ type: 'about:blank', title: TITLES[status], status, detail, reason }), {
    status,
    headers: { 'content-type': 'application/problem+json', 'cache-control': 'no-store' },
  });
}

/** The module worker's handlers besides `fetch`: vertical-host's `withInvocationLog` list. */
const OTHER_HANDLERS = ['scheduled', 'queue', 'email', 'tail', 'trace', 'alarm', 'test'] as const;

/** Wrap a worker's `fetch` so the platform's identity routes are answered here. Every other request is the worker's own. */
export function withIdentityCarryRoutes<Env>(worker: EntryWorker<Env>, options: { readonly namespace: (env: Env) => unknown }): EntryWorker<Env> {
  const inner = (worker as EntryWorker<Env> | undefined)?.fetch;
  if (typeof inner !== 'function') return worker;
  const wrapped: EntryWorker<Env> = {};
  for (const name of OTHER_HANDLERS) {
    const h = worker[name];
    if (typeof h === 'function') wrapped[name] = (h as (...a: unknown[]) => unknown).bind(worker);
  }
  wrapped.fetch = (request: Request, env: Env, ctx: unknown) => {
    const { pathname } = new URL(request.url);
    const op = pathname.startsWith(IDENTITY_CARRY_PATH) ? OPS.find((o) => pathname === IDENTITY_CARRY_PATH + o) : undefined;
    return op === undefined ? inner.call(worker, request, env, ctx) : answer(request, op, options.namespace(env));
  };
  return wrapped;
}

async function answer(request: Request, op: CarryOp, namespace: unknown): Promise<Response> {
  // First, so a caller with no signature learns nothing else about the route.
  if (wireVerifiedCallerOf(request)?.iss !== 'platform') return problem(403, 'not-signed', "this route answers only a call the platform signed, verified by this deployment's entry");
  if (request.method !== 'POST') return problem(405, 'method', 'this route takes a POST');
  const input: unknown = await request.json().catch(() => undefined);
  if (!isRecord(input) || typeof input['tenantId'] !== 'string' || !ID.test(input['tenantId'])) return problem(400, 'invalid', "'tenantId' is missing or not valid");
  try {
    const store = namespace as StoreNamespace;
    const said = await store.get(store.idFromName(input['tenantId']))[METHOD](op, input);
    if (said.ok) return Response.json(said.value, { headers: { 'cache-control': 'no-store' } });
    return problem(STATUS[said.reason] ?? 409, said.reason, said.detail);
  } catch {
    // The message may hold a value: the store's own errors quote what they were given.
    return problem(500, 'failed', 'the identity store failed; nothing it had begun was written');
  }
}
