/**
 * Track B, step B (broker RFC §6.2, #3466): a delivery broker's rows copied between the two databases
 * one object can hold, its own storage and its facet's, and the two held equal before either serves.
 *
 * This is the copy and the compare a move is made of, both ways, and the refusals in front of them. The
 * move itself, what stops the broker and which form serves, is `broker-mover.ts`'s.
 *
 * One copy (`copyBroker`) has two ends, each a {@link BrokerEnd} over one database. The source is read
 * and never written. The target takes rows for one attempt, by its id, and is not a broker meanwhile:
 * a broker's store changes rows as it opens (it owes held messages to its receivers), so the target runs
 * the schema's steps and nothing else until the rows are in.
 *
 * - **Every `broker_*` table goes, by name from the database**, so one added by a later step goes too. A
 *   table or a key-value entry this does not know refuses the copy rather than staying behind.
 * - **Messages go first.** The schema's triggers stamp a message as its deliveries arrive, and leave one
 *   whose stamps came with it as they are.
 * - **The numbering goes after the rows** (`sqlite_sequence`): inserting them moves it, and it can stand
 *   above every row, or have none. It is part of the lake's key, so it is never set lower.
 * - **What each end would do next is asked of a broker opened over the rows, then undone** (`viewOf`):
 *   its receivers, what is carried for it, and its next wake.
 *
 * The compare reads values as the runtime hands them over, not through SQL's `quote()`, which ends a text
 * at its first NUL character and would call two different texts equal. The runtime hands a whole number
 * beyond 2^53 over rounded, at both ends alike, so no compare can see it changed: one refuses the copy.
 */
import { DurableObject } from 'cloudflare:workers';
import { BROKER_MOVE_REFUSED, BrokerStore, PEER_RECEIVER, type BrokerSql } from '@substrat-run/kernel';
import { SUPERVISOR_MARKER_TABLE } from './scope-facets.js';
import { BROKER_ATTEMPT_KEY } from './broker-facet-seam.js';
import { BROKER_FAILED_PASSES_KEY, brokerMoveViewOf } from './delivery-broker-do.js';

/** One receiver as a broker built from this version has it: what decides which rows it is owed, and in which order. */
export interface BrokerReceiverView {
  readonly name: string;
  readonly eventTypes: readonly string[] | null;
  readonly explicit: boolean;
  readonly ordered: boolean;
}

/** What a broker opened over an end's rows would be: asked of the class itself (`brokerMoveViewOf`). */
export interface BrokerMoveView {
  readonly receivers: readonly BrokerReceiverView[];
  readonly carried: { readonly relay: boolean; readonly telemetry: boolean; readonly counts: boolean; readonly deliveryEvents: boolean };
  /** Epoch ms the broker next needs waking for, or null. */
  readonly wakeAt: number | null;
}

/** What one end holds, as values that can be compared and carried over RPC. */
export interface BrokerFacts {
  readonly schemaVersion: number;
  readonly tables: readonly { readonly name: string; readonly rows: number; readonly bytes: number; readonly digest: string }[];
  /** `sqlite_sequence`'s rows for the broker's tables. */
  readonly counters: readonly { readonly name: string; readonly seq: number }[];
  /** The failed-pass count, as stored, or null. */
  readonly failedPasses: BrokerFailedPasses | null;
  /** The open deliveries (pending or dead), per receiver. */
  readonly open: readonly { readonly receiver: string; readonly deliveries: number }[];
  /** Tables and key-value entries that are not a broker's: the copy knows nothing about them. */
  readonly unknown: readonly string[];
}

export interface BrokerFailedPasses {
  readonly n: number;
  readonly at: number;
}

/** Where a page starts: after this row of this table. */
export interface BrokerCursor {
  readonly table: string;
  readonly after: number;
}

export interface BrokerPage {
  readonly table: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly SqlStorageValue[])[];
  /** Where the next page starts, or null after the last. */
  readonly next: BrokerCursor | null;
}

/** What goes after the rows. */
export type BrokerTail = Pick<BrokerFacts, 'counters' | 'failedPasses'>;

/** The end rows are read from. */
export interface BrokerSource {
  facts(): Promise<BrokerFacts>;
  view(): Promise<BrokerMoveView>;
  page(from: BrokerCursor | null, bytes: number): Promise<BrokerPage>;
}

/** The end rows are copied into, for one attempt: every call names it, and any other is refused. */
export interface BrokerTarget {
  begin(attempt: string): Promise<{ facts: BrokerFacts; view: BrokerMoveView }>;
  take(attempt: string, page: BrokerPage): Promise<void>;
  /** The numbering and the failed-pass count, then everything made durable, then what the end holds. */
  finish(attempt: string, tail: BrokerTail): Promise<{ facts: BrokerFacts; view: BrokerMoveView }>;
}

/** The move cannot be made, and why, each reason in words. Nothing was copied. */
export class BrokerMoveRefused extends Error {
  override readonly name = 'BrokerMoveRefused';
  constructor(readonly reasons: readonly string[]) {
    super(`${BROKER_MOVE_REFUSED}${reasons.join('; ')}`);
  }
}

/** The rows were copied and the two ends are not equal: the copy must not serve. */
export class BrokerMoveDiffers extends Error {
  override readonly name = 'BrokerMoveDiffers';
  constructor(readonly differences: readonly string[]) {
    super(`broker move given up: the copy differs from its source: ${differences.join('; ')}`);
  }
}

/** The object's key-value entries for a move (`broker-mover.ts`): its mark while it runs, how the last one ended, and staff's note that shuts it. */
export const BROKER_MOVING_KEY = 'broker:moving';
export const BROKER_LAST_MOVE_KEY = 'broker:last-move';
export const BROKER_SHUT_KEY = 'broker:shut';
/** The keys a copy leaves where they are: the failed passes travel beside the rows, and a move is the object's own. */
const OWN_KEYS: ReadonlySet<string> = new Set([BROKER_FAILED_PASSES_KEY, BROKER_MOVING_KEY, BROKER_LAST_MOVE_KEY, BROKER_SHUT_KEY]);

/** How much one page carries, in characters of text (a number counts as eight). One larger row goes alone. */
export const BROKER_PAGE_BYTES = 1024 * 1024;

const MESSAGES = 'broker_messages';
const SCHEMA = 'broker_schema';
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
const sizeOf = (row: readonly SqlStorageValue[]) => row.reduce<number>((n, v) => n + (typeof v === 'string' ? v.length : 8), 0);

/** A whole number the runtime may have rounded on its way out of the database. */
const inexact = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v);

/** `BrokerSql` over an object's or a facet's own storage. */
export const brokerSqlOver = (storage: DurableObjectStorage): BrokerSql => ({
  run: (q, ...params) => void storage.sql.exec(q, ...params),
  all: <T>(q: string, ...params: unknown[]) => storage.sql.exec(q, ...params).toArray() as T[],
  transaction: (fn) => storage.transactionSync(fn),
});

export interface BrokerEndOptions {
  /**
   * A broker of this version constructed over this end's storage, for `view` alone: whatever it writes is
   * rolled back. Its env must bind no object-work dataset, which wraps the storage it is handed.
   */
  readonly open: () => object;
  /** The attempt this end takes rows for now, read at every call, or null when it takes none. */
  readonly attempt?: () => string | null;
  /** On the way back the object still holds the rows it had: clear them as the attempt begins. Else rows there refuse it. */
  readonly clears?: boolean;
}

/** One database of a move: the object's own storage, or, inside the facet, the facet's. */
export class BrokerEnd implements BrokerSource, BrokerTarget {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly opts: BrokerEndOptions,
  ) {}

  #all<T>(query: string, ...params: unknown[]): T[] {
    return this.storage.sql.exec(query, ...params).toArray() as T[];
  }

  /** The broker's tables, messages first, without the schema's own, which each end keeps by running the steps. */
  #tables(): string[] {
    const names = this.#all<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'broker\\_%' ESCAPE '\\' AND name <> ? ORDER BY name <> ?, name`,
      SCHEMA,
      MESSAGES,
    );
    return names.map((r) => r.name);
  }

  #counters(): { name: string; seq: number }[] {
    if (this.#all(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'`).length === 0) return [];
    const counters = this.#all<{ name: string; seq: number }>(`SELECT name, seq FROM sqlite_sequence WHERE name LIKE 'broker\\_%' ESCAPE '\\' ORDER BY name`);
    const beyond = counters.find((c) => inexact(c.seq));
    if (beyond) throw new BrokerMoveRefused([`the numbering of ${beyond.name} is beyond 2^53, which a copy would round`]);
    return counters;
  }

  async facts(): Promise<BrokerFacts> {
    const names = this.#tables();
    const tables: { name: string; rows: number; bytes: number; digest: string }[] = [];
    for (const name of names) {
      let [rows, bytes, digest] = [0, 0, ''];
      for (let from: BrokerCursor | null = { table: name, after: 0 }; from?.table === name; ) {
        const page: BrokerPage = this.#page(from, BROKER_PAGE_BYTES);
        rows += page.rows.length;
        bytes += page.rows.reduce((n, r) => n + sizeOf(r), 0);
        // Each page's digest is over the one before it, so the whole table, in order, is in the last.
        digest = await sha256(JSON.stringify([digest, page.columns, page.rows]));
        from = page.next;
      }
      tables.push({ name, rows, bytes, digest });
    }
    const keys = await this.storage.list();
    const strangers = this.#all<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'broker\\_%' ESCAPE '\\'
         AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name <> ? ORDER BY name`,
      SUPERVISOR_MARKER_TABLE,
    );
    return {
      schemaVersion: this.#version(),
      tables,
      counters: this.#counters(),
      failedPasses: (await this.storage.get<BrokerFailedPasses>(BROKER_FAILED_PASSES_KEY)) ?? null,
      open: names.includes('broker_deliveries')
        ? this.#all(
            `SELECT receiver, COUNT(*) AS deliveries FROM broker_deliveries WHERE state IN ('pending', 'dead') GROUP BY receiver ORDER BY receiver`,
          )
        : [],
      unknown: [...strangers.map((r) => `table ${r.name}`), ...[...keys.keys()].filter((k) => !OWN_KEYS.has(k)).map((k) => `key ${k}`)],
    };
  }

  #version(): number {
    if (this.#all(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, SCHEMA).length === 0) return 0;
    return Number(this.#all<{ version: number }>(`SELECT version FROM ${SCHEMA}`)[0]?.version ?? 0);
  }

  /**
   * What a broker of this version, opened over these rows, would be. Opened for real and rolled back, so
   * neither what its store writes as it opens nor, on the way back, the marker taken away for it stays.
   */
  async view(): Promise<BrokerMoveView> {
    const undo = new Error('broker move: a view is never kept');
    let view: BrokerMoveView | undefined;
    try {
      this.storage.transactionSync(() => {
        // The object's class refuses storage a supervisor served, and this end may be exactly that.
        this.storage.sql.exec(`DROP TABLE IF EXISTS ${SUPERVISOR_MARKER_TABLE}`);
        view = brokerMoveViewOf(this.opts.open());
        throw undo;
      });
    } catch (err) {
      if (err !== undo) throw err;
    }
    return view!;
  }

  async page(from: BrokerCursor | null, bytes: number): Promise<BrokerPage> {
    return this.#page(from ?? { table: MESSAGES, after: 0 }, bytes);
  }

  #page(from: BrokerCursor, bytes: number): BrokerPage {
    const tables = this.#tables();
    const at = tables.indexOf(from.table);
    if (at < 0) throw new Error(`broker move: '${from.table}' is not one of this broker's tables`);
    // A row at a time, each cursor read to its end: one left open keeps its table locked, and the object's
    // next schema change (the marker's, on the way back) then fails.
    const rowAfter = (rowid: number) => this.storage.sql.exec(`SELECT rowid, * FROM ${quoted(from.table)} WHERE rowid > ? ORDER BY rowid LIMIT 1`, rowid);
    const rows: SqlStorageValue[][] = [];
    let [columns, last, size, more]: [string[], number, number, boolean] = [[], from.after, 0, false];
    for (;;) {
      const cursor = rowAfter(last);
      columns = cursor.columnNames.slice(1);
      const found = [...cursor.raw()][0];
      if (found === undefined) break;
      const [rowid, ...row] = found;
      if (row.some((v) => v instanceof ArrayBuffer)) throw new BrokerMoveRefused([`${from.table} holds a blob, which no broker table does`]);
      if (found.some(inexact)) throw new BrokerMoveRefused([`${from.table} holds a whole number beyond 2^53, which a copy would round`]);
      const weight = sizeOf(row);
      if (rows.length > 0 && size + weight > bytes) {
        more = true;
        break;
      }
      rows.push(row);
      size += weight;
      last = Number(rowid);
    }
    const following = tables[at + 1];
    return {
      table: from.table,
      columns,
      rows,
      next: more ? { table: from.table, after: last } : following === undefined ? null : { table: following, after: 0 },
    };
  }

  #refuseOther(attempt: string): void {
    const current = this.opts.attempt?.() ?? null;
    if (current === null || attempt !== current) {
      throw new BrokerMoveRefused([`attempt '${attempt}' is not the one this end takes rows for`]);
    }
  }

  /** Every row of the broker, and no counter. For the caller to put in a transaction. */
  clear(): void {
    // Messages first: a delivery deleted while its message is there makes the schema stamp the message.
    for (const table of this.#tables()) this.storage.sql.exec(`DELETE FROM ${quoted(table)}`);
  }

  async begin(attempt: string): Promise<{ facts: BrokerFacts; view: BrokerMoveView }> {
    this.#refuseOther(attempt);
    if (this.opts.clears) {
      this.storage.transactionSync(() => this.clear());
    }
    const held = this.#tables().filter((table) => this.#all(`SELECT 1 FROM ${quoted(table)} LIMIT 1`).length > 0);
    if (held.length > 0) throw new BrokerMoveRefused([`the target already holds rows, in ${held.join(', ')}`]);
    // Over no rows, a store with no receivers runs the schema's steps and does nothing else.
    new BrokerStore(brokerSqlOver(this.storage), { subscriptions: [] });
    return { facts: await this.facts(), view: await this.view() };
  }

  async take(attempt: string, page: BrokerPage): Promise<void> {
    this.#refuseOther(attempt);
    if (!this.#tables().includes(page.table)) throw new BrokerMoveRefused([`the target has no table '${page.table}'`]);
    const insert =
      `INSERT INTO ${quoted(page.table)} (${page.columns.map(quoted).join(', ')}) ` + `VALUES (${page.columns.map(() => '?').join(', ')})`;
    this.storage.transactionSync(() => {
      for (const row of page.rows) this.storage.sql.exec(insert, ...row);
    });
  }

  async finish(attempt: string, tail: BrokerTail): Promise<{ facts: BrokerFacts; view: BrokerMoveView }> {
    this.#refuseOther(attempt);
    const tables = this.#tables();
    this.storage.transactionSync(() => {
      const standing = new Map(this.#counters().map((c) => [c.name, c.seq]));
      for (const { name, seq } of tail.counters) {
        if (!tables.includes(name)) throw new BrokerMoveRefused([`the target has no table '${name}' to number`]);
        const at = standing.get(name);
        if (at !== undefined && at > seq) throw new BrokerMoveRefused([`${name} is numbered to ${at} here, and would go back to ${seq}`]);
        if (at === undefined) this.storage.sql.exec('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)', name, seq);
        else this.storage.sql.exec('UPDATE sqlite_sequence SET seq = ? WHERE name = ?', seq, name);
      }
    });
    if (tail.failedPasses === null) await this.storage.delete(BROKER_FAILED_PASSES_KEY);
    else await this.storage.put(BROKER_FAILED_PASSES_KEY, tail.failedPasses);
    await this.storage.sync();
    return { facts: await this.facts(), view: await this.view() };
  }
}

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const receiverKey = (r: BrokerReceiverView) => JSON.stringify([r.eventTypes, r.explicit, r.ordered]);

/**
 * Why a broker as `from` may not be served as `to`, before any row is copied. A receiver only the source
 * has is a refusal when a delivery is open for it: such a delivery would never go and never die, and the
 * copy would still compare equal. One it owes nothing is named in the report (`missingReceivers`), since a
 * new message is then owed what the target has.
 *
 * With `peerCalls` that is not enough for the peer receiver: the app's next queued peer call would go
 * another way after the move, with nothing here saying so. A target without it refuses, owed or not.
 */
export function brokerMoveRefusals(
  from: { facts: BrokerFacts; view: BrokerMoveView },
  to: { facts: BrokerFacts; view: BrokerMoveView },
  asked: Pick<BrokerMoveAsked, 'peerCalls' | 'limit'>,
): string[] {
  const out = from.facts.unknown.map((what) => `the source holds something the move does not carry: ${what}`);
  if (from.facts.schemaVersion !== to.facts.schemaVersion) {
    out.push(`the source's schema is at step ${from.facts.schemaVersion} and the target's at ${to.facts.schemaVersion}`);
  }
  // Not said is not no: it may come from a caller the compiler never saw.
  if (typeof asked.peerCalls !== 'boolean') out.push('whoever asked did not say whether the broker delivers this app\'s queued peer calls');
  const has = new Map(to.view.receivers.map((r) => [r.name, r]));
  for (const { receiver, deliveries } of from.facts.open) {
    if (!has.has(receiver)) out.push(`${deliveries} open deliveries are for the receiver '${receiver}', which the target does not have`);
  }
  if (asked.limit) {
    const rows = from.facts.tables.reduce((n, t) => n + t.rows, 0);
    const bytes = from.facts.tables.reduce((n, t) => n + t.bytes, 0);
    if (rows > asked.limit.rows) out.push(`it holds ${rows} rows, more than the ${asked.limit.rows} one stop may copy`);
    if (bytes > asked.limit.bytes) out.push(`it holds ${bytes} bytes, more than the ${asked.limit.bytes} one stop may copy`);
  }
  if (asked.peerCalls && !has.has(PEER_RECEIVER)) {
    out.push(`the broker delivers this app's queued peer calls, and the target has no receiver '${PEER_RECEIVER}' for them`);
  }
  for (const r of from.view.receivers) {
    const there = has.get(r.name);
    if (there && receiverKey(there) !== receiverKey(r)) out.push(`the receiver '${r.name}' takes other messages, or in another order, at the target`);
  }
  for (const what of ['relay', 'telemetry', 'counts', 'deliveryEvents'] as const) {
    if (from.view.carried[what] !== to.view.carried[what]) {
      out.push(`${what} is carried for the ${from.view.carried[what] ? 'source' : 'target'} and not for the ${from.view.carried[what] ? 'target' : 'source'}`);
    }
  }
  return out;
}

/** Everything the two ends must agree on after a copy, each disagreement in words. */
export function brokerMoveDifferences(
  from: { facts: BrokerFacts; view: BrokerMoveView },
  to: { facts: BrokerFacts; view: BrokerMoveView },
): string[] {
  const out: string[] = [];
  const same = (what: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${what}: ${JSON.stringify(a)} at the source, ${JSON.stringify(b)} at the target`);
  };
  same('schema step', from.facts.schemaVersion, to.facts.schemaVersion);
  same('tables', from.facts.tables.map((t) => t.name), to.facts.tables.map((t) => t.name));
  const there = new Map(to.facts.tables.map((t) => [t.name, t]));
  for (const t of from.facts.tables) {
    const other = there.get(t.name);
    if (!other) continue;
    same(`rows in ${t.name}`, t.rows, other.rows);
    if (t.rows === other.rows && t.digest !== other.digest) out.push(`${t.name}: the same number of rows, and not the same rows`);
  }
  same('numbering', from.facts.counters, to.facts.counters);
  same('failed passes', from.facts.failedPasses, to.facts.failedPasses);
  same('next wake', from.view.wakeAt, to.view.wakeAt);
  return out;
}

/** What whoever starts a move has to say, since no broker can: it is the control plane's to know. */
export interface BrokerMoveAsked {
  /** Whether the platform has this app's queued peer calls on the broker (`DELIVERY_BROKER_PEER`). */
  readonly peerCalls: boolean;
  /** The most one stop may copy, counted as the report counts it. */
  readonly limit?: { readonly rows: number; readonly bytes: number };
  /** Default `BROKER_PAGE_BYTES`. */
  readonly pageBytes?: number;
}

export interface BrokerCopyReport {
  readonly rows: number;
  readonly bytes: number;
  readonly pages: number;
  /** Receivers the source has and the target has not, owed nothing now. */
  readonly missingReceivers: readonly string[];
  /** When the copy next needs waking for, or null. */
  readonly wakeAt: number | null;
}

/**
 * Copy one broker for one attempt, and hold the two ends equal. Throws `BrokerMoveRefused` before a row is
 * copied and `BrokerMoveDiffers` after; on either, or any other throw, the target must be thrown away and
 * another attempt begun. The caller has stopped the source: a row that changes while this runs makes the
 * compare differ, which is the answer wanted.
 */
export async function copyBroker(from: BrokerSource, to: BrokerTarget, attempt: string, asked: BrokerMoveAsked): Promise<BrokerCopyReport> {
  const pageBytes = asked.pageBytes ?? BROKER_PAGE_BYTES;
  const before = { facts: await from.facts(), view: await from.view() };
  const reasons = brokerMoveRefusals(before, await to.begin(attempt), asked);
  if (reasons.length > 0) throw new BrokerMoveRefused(reasons);
  let pages = 0;
  for (let at: BrokerCursor | null = null, first = true; first || at !== null; first = false) {
    const page: BrokerPage = await from.page(at, pageBytes);
    if (page.rows.length > 0) {
      await to.take(attempt, page);
      pages += 1;
    }
    at = page.next;
  }
  const copied = await to.finish(attempt, { counters: before.facts.counters, failedPasses: before.facts.failedPasses });
  // The source as it is now, not as it was: what it took meanwhile is missing from the copy.
  const differences = brokerMoveDifferences({ facts: await from.facts(), view: await from.view() }, copied);
  if (differences.length > 0) throw new BrokerMoveDiffers(differences);
  const names = new Set(copied.view.receivers.map((r) => r.name));
  return {
    rows: copied.facts.tables.reduce((n, t) => n + t.rows, 0),
    bytes: copied.facts.tables.reduce((n, t) => n + t.bytes, 0),
    pages,
    wakeAt: copied.view.wakeAt,
    missingReceivers: before.view.receivers.filter((r) => !names.has(r.name)).map((r) => r.name),
  };
}

/**
 * The class a facet runs while rows are copied into it, or out of it on the way back: an end of the move
 * and no broker. It delivers nothing and answers no scope, since it has none of a broker's methods. The
 * attempt is a constant of the entry it is loaded through (`BROKER_ATTEMPT_KEY`), so nothing about it is stored.
 */
export function brokerMoveFacet(
  Facet: new (ctx: DurableObjectState, env: never) => object,
): new (ctx: DurableObjectState, env: Record<string, unknown>) => DurableObject<Record<string, unknown>> & BrokerSource & BrokerTarget {
  return class BrokerMoveFacet extends DurableObject<Record<string, unknown>> implements BrokerSource, BrokerTarget {
    readonly #end: BrokerEnd;
    constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
      super(ctx, env);
      const attempt = env[BROKER_ATTEMPT_KEY];
      this.#end = new BrokerEnd(ctx.storage, {
        open: () => new Facet(ctx, env as never),
        attempt: () => (typeof attempt === 'string' && attempt !== '' ? attempt : null),
      });
    }
    facts() { return this.#end.facts(); }
    view() { return this.#end.view(); }
    page(from: BrokerCursor | null, bytes: number) { return this.#end.page(from, bytes); }
    begin(attempt: string) { return this.#end.begin(attempt); }
    take(attempt: string, page: BrokerPage) { return this.#end.take(attempt, page); }
    finish(attempt: string, tail: BrokerTail) { return this.#end.finish(attempt, tail); }
  };
}
