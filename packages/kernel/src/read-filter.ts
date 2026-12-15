/**
 * What a read depends on, and which writes could change it (RFC live-client §5, #4361 row 6).
 *
 * The base rule is that every commit makes every read suspect. Everything here only saves work, and
 * every guess it makes is on the side of "suspect":
 *
 * - **A read is recorded while it runs.** The tables named in the text of every statement it sends
 *   through the scope's one SQL handle are collected, the kernel's own tables included, so the
 *   grants and roles a check looked at are part of the record. A view, or a text the scanner cannot
 *   read, counts as everything, and a view carries the clock and chance marks of every view's body.
 *   A single-quoted name that is also a table's counts as that table: SQLite reads `FROM 'items'` as
 *   the table.
 * - **A write is matched by the tables its text names, closed over the schema**: a trigger on a
 *   written table writes what its body names, and a foreign key's cascade writes the tables that
 *   reference it. A schema change counts as everything.
 * - **The mark** says how far a commit can be trusted to tell the read changed: `full` (only a
 *   commit can change it), `partly` (time or something outside the scope can too, so the page polls
 *   it) and `poll` (never run on a commit).
 *
 * Pure: a host supplies the schema rows and runs the statements. The revision and the notes never
 * leave the scope.
 */
import { tokenizeSql, type SqlToken, SPINE_PREFIX } from '@substrat-run/contracts';
import { isWriteStatement } from './carried-copy.js';
import { changesSchema } from './spine-guard.js';

/** How far a commit can be trusted to say a read changed (RFC live-client §5). */
export type LiveMark = 'full' | 'partly' | 'poll';

/** Every table. What a view, a schema change or a text the scanner cannot read stands for. */
export const EVERY_TABLE = 'every table' as const;

/** Lowercased table names, or every table. */
export type TableSet = ReadonlySet<string> | typeof EVERY_TABLE;

/** One row of `sqlite_master`, as a host reads it. */
export interface SchemaRow {
  readonly type: string;
  readonly name: string;
  readonly tbl_name: string;
  readonly sql: string | null;
}

/** The parts of the schema the filter reads. Built once per schema, kept until a statement changes it. */
export interface ScopeSchema {
  readonly tables: ReadonlySet<string>;
  readonly views: ReadonlySet<string>;
  /** A table → the tables its triggers' text names (the table itself included). */
  readonly triggered: ReadonlyMap<string, ReadonlySet<string>>;
  /** A table → the tables whose foreign keys reference it, and so take its cascades. */
  readonly referencedBy: ReadonlyMap<string, ReadonlySet<string>>;
  /** The kernel's own tables that carry an `expires_at` column: a check that reads one may change with time. */
  readonly expiring: ReadonlySet<string>;
  /** Every view body's text marks together: what a statement naming any view takes on. */
  readonly viewMarks: TextMarks;
}

const lower = (s: string) => s.toLowerCase();
/** The name a token means, schema prefix dropped (`main.items` is `items`). */
const nameOf = (t: SqlToken): string => lower(t.parts ? t.parts[t.parts.length - 1]! : t.text);
/** A string literal. Counted as a name only where it matches one, which over-approximates. */
const isLiteral = (t: SqlToken): boolean => t.quote === "'";

function addTo(map: Map<string, Set<string>>, key: string, value: string): void {
  let set = map.get(key);
  if (!set) map.set(key, (set = new Set()));
  set.add(value);
}

export function schemaOf(rows: readonly SchemaRow[]): ScopeSchema {
  const tables = new Set<string>();
  const views = new Set<string>();
  for (const row of rows) {
    if (row.type === 'table') tables.add(lower(row.name));
    else if (row.type === 'view') views.add(lower(row.name));
  }
  const triggered = new Map<string, Set<string>>();
  const referencedBy = new Map<string, Set<string>>();
  const expiring = new Set<string>();
  for (const row of rows) {
    if (!row.sql) continue;
    const tokens = scan(row.sql);
    if (row.type === 'trigger') {
      const on = lower(row.tbl_name);
      // Over-approximate: every table the trigger's text names, its WHEN and its body alike, a
      // single-quoted one included (`INSERT INTO 'log'` writes the table).
      for (const t of tokens ?? []) if (!t.punct && tables.has(nameOf(t))) addTo(triggered, on, nameOf(t));
      // A trigger whose text cannot be read writes everything a write to its table could.
      if (tokens === null || tokens.some((t) => !t.punct && views.has(nameOf(t)))) addTo(triggered, on, '*');
    } else if (row.type === 'table') {
      const self = lower(row.name);
      if (tokens === null) continue;
      for (let i = 0; i < tokens.length - 1; i += 1) {
        const t = tokens[i]!;
        if (!t.quoted && lower(t.text) === 'references') addTo(referencedBy, nameOf(tokens[i + 1]!), self);
      }
      if (self.startsWith(SPINE_PREFIX) && tokens.some((t) => !isLiteral(t) && lower(t.text) === 'expires_at')) expiring.add(self);
    }
  }
  // A view's body is not in the statement that names it, so its clock and chance would be lost.
  let clock = false;
  let chance = false;
  for (const row of rows) {
    if (row.type !== 'view') continue;
    const marks = textMarks(row.sql ?? '');
    clock ||= marks.clock;
    chance ||= marks.chance;
  }
  return { tables, views, triggered, referencedBy, expiring, viewMarks: { clock, chance } };
}

function scan(sql: string): SqlToken[] | null {
  try {
    return tokenizeSql(sql, { punctuation: true });
  } catch {
    return null;
  }
}

/** The tables a statement's text names. A view, or a text the scanner cannot read, is every table. */
export function tablesNamed(sql: string, schema: ScopeSchema): TableSet {
  const tokens = scan(sql);
  if (tokens === null) return EVERY_TABLE;
  const found = new Set<string>();
  for (const t of tokens) {
    if (t.punct) continue;
    const name = nameOf(t);
    if (schema.views.has(name)) return EVERY_TABLE;
    if (schema.tables.has(name)) found.add(name);
  }
  return found;
}

/** The tables a write can change: the ones it names, closed over triggers and foreign-key cascades. */
export function tablesWritten(sql: string, schema: ScopeSchema): TableSet {
  const named = tablesNamed(sql, schema);
  if (named === EVERY_TABLE) return EVERY_TABLE;
  const out = new Set<string>();
  const queue = [...named];
  while (queue.length > 0) {
    const table = queue.pop()!;
    if (out.has(table)) continue;
    out.add(table);
    for (const next of schema.triggered.get(table) ?? []) {
      if (next === '*') return EVERY_TABLE;
      queue.push(next);
    }
    for (const next of schema.referencedBy.get(table) ?? []) queue.push(next);
  }
  return out;
}

/** What a statement's own text says about time and chance (SQLite's clock, `random()`). */
export interface TextMarks {
  /** Reads SQLite's own clock: `'now'`, `CURRENT_TIMESTAMP`, or a date function with no time given. */
  readonly clock: boolean;
  /** Calls `random()` or `randomblob()`: two runs over the same data may differ. */
  readonly chance: boolean;
  /**
   * Calls a date function with arguments, so a bound `'now'` reads the clock. The scanner cannot see
   * a binding (`?` leaves no token, `:t` reads as a name), so the host judges the bindings per run.
   */
  readonly dates?: boolean;
}

const CLOCK_WORDS = new Set(['current_timestamp', 'current_date', 'current_time']);
const DATE_FUNCTIONS = new Set(['date', 'time', 'datetime', 'julianday', 'unixepoch', 'strftime', 'timediff']);
const CHANCE_FUNCTIONS = new Set(['random', 'randomblob']);

/**
 * What a statement's text says about time and chance. Given the schema, a statement that names a
 * view takes on what the views' bodies say.
 */
export function textMarks(sql: string, schema?: ScopeSchema): TextMarks {
  const tokens = scan(sql);
  // Unreadable: assume the worst of both.
  if (tokens === null) return { clock: true, chance: true };
  let clock = false;
  let chance = false;
  let dates = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    if (t.punct) continue;
    const word = lower(t.text);
    if (schema?.views.has(nameOf(t))) {
      clock ||= schema.viewMarks.clock;
      chance ||= schema.viewMarks.chance;
    }
    // `'now'` first: the tokenizer drops operators, so `'now' || ('')` puts it right before a `(`.
    if (isLiteral(t) && word === 'now') clock = true;
    const open = tokens[i + 1];
    // A call, however its name is quoted: SQLite runs `"random"()` as `random()`.
    if (open?.punct && open.text === '(') {
      if (CHANCE_FUNCTIONS.has(word)) chance = true;
      // `date()` and `strftime('%s')` read the clock: no time value is given. Over-approximate the
      // one-argument `strftime`, whose only argument is its format. Any other call may be given
      // `'now'` in a binding.
      if (DATE_FUNCTIONS.has(word)) {
        const close = tokens[i + 2];
        const one = tokens[i + 3];
        if (close?.punct && close.text === ')') clock = true;
        else if (word === 'strftime' && one?.punct && one.text === ')') clock = true;
        else dates = true;
      }
      continue;
    }
    if (t.quoted) continue;
    if (CLOCK_WORDS.has(word)) clock = true;
  }
  return dates && !clock ? { clock, chance, dates } : { clock, chance };
}

/** Whether a binding is SQLite's `'now'`, which a date function reads as the clock. */
const isNow = (value: unknown): boolean => typeof value === 'string' && value.trim().toLowerCase() === 'now';

/**
 * Which tables were written, and when, since the object woke (RFC live-client §4, step 1). In memory
 * only: a sleep forgets it, and then a moved revision is what makes a read suspect. `epoch` tells a
 * check taken before the sleep from one taken after it.
 */
export class WriteNotes {
  readonly epoch: string;
  private stamp = 0;
  private everything = -1;
  private readonly last = new Map<string, number>();

  constructor(epoch: string) {
    this.epoch = epoch;
  }

  /** Where the notes stand now. A check takes this before it runs anything. */
  get at(): number {
    return this.stamp;
  }

  wrote(tables: TableSet): void {
    this.stamp += 1;
    if (tables === EVERY_TABLE) {
      this.everything = this.stamp;
      return;
    }
    for (const table of tables) this.last.set(table, this.stamp);
  }

  /** Whether any of `tables` may have been written after `since`. */
  writtenSince(tables: TableSet, since: number): boolean {
    if (this.everything > since) return true;
    if (tables === EVERY_TABLE) return this.stamp > since;
    for (const table of tables) if ((this.last.get(table) ?? -1) > since) return true;
    return false;
  }
}

/** Where a read was checked: the notes' epoch and stamp, and the durable revision the run saw. */
export interface CheckedAt {
  readonly epoch: string;
  readonly stamp: number;
  readonly revision: number;
}

/**
 * Whether a read checked at `checked` over `tables` still holds without running it again. In the
 * epoch it was checked in, the notes decide. After a sleep they are gone, and only an unmoved
 * revision says no commit was missed.
 */
export function stillClean(checked: CheckedAt | null, tables: TableSet, notes: WriteNotes, revision: number): boolean {
  if (checked === null) return false;
  if (checked.epoch === notes.epoch) return !notes.writtenSince(tables, checked.stamp);
  return checked.revision === revision;
}

/** What one read's run touched, as a host records it. */
export interface ReadRecord {
  tables: TableSet;
  /** `ctx.now()`, SQLite's clock, or a kernel table whose rows expire later than the run's clock. */
  clock: boolean;
  /** Something outside the scope: the directory, a profile, a store proof, a sealed secret, a job, an attachment. */
  outside: boolean;
  /** `random()`: two runs over the same data may differ. */
  chance: boolean;
}

export function emptyRecord(): ReadRecord {
  return { tables: new Set<string>(), clock: false, outside: false, chance: false };
}

/**
 * Add a statement's tables and text marks to a record. `bindings` are the values the statement runs
 * with: a date function given `'now'` through one reads the clock.
 */
export function recordStatement(record: ReadRecord, tables: TableSet, marks: TextMarks, bindings: readonly unknown[] = []): void {
  if (marks.clock || (marks.dates === true && bindings.some(isNow))) record.clock = true;
  if (marks.chance) record.chance = true;
  if (record.tables === EVERY_TABLE) return;
  if (tables === EVERY_TABLE) {
    record.tables = EVERY_TABLE;
    return;
  }
  for (const t of tables) (record.tables as Set<string>).add(t);
}

/**
 * How a read that ran was answered, as far as the mark cares. `stopped` is a run in a pass that
 * reached outside the scope and was stopped there. A read that did not run (`later`) earns no mark.
 */
export type AnswerKind = 'answer' | 'refusal' | 'failure' | 'alone' | 'stopped';

/**
 * The mark one run earns (RFC live-client §5's table). Set again on every run, because it can change
 * with the data.
 */
export function markOf(kind: AnswerKind, record: ReadRecord): LiveMark {
  if (kind === 'failure' || kind === 'alone' || record.chance) return 'poll';
  if (kind === 'stopped' || record.outside || record.clock) return 'partly';
  return 'full';
}

/**
 * The codes that are an answer rather than a failure: access withdrawn or never given, or a thing
 * that is not there. A refusal is compared like any answer, so a withdrawn share is a change.
 */
const REFUSALS: ReadonlySet<string> = new Set(['permission_denied', 'forbidden', 'not_found']);

export function isRefusalCode(code: string | undefined): boolean {
  return code !== undefined && REFUSALS.has(code);
}

/** The text a refusal's token is made from: its code and its message, in the scope (RFC §4). */
export function refusalText(code: string, message: string): string {
  return JSON.stringify({ refused: code, message });
}

/** The thrown value a host's outside-call gate uses to stop a run before the call (RFC §5). */
export class OutsideStopped extends Error {
  constructor(what: string) {
    super(`a read run on a commit stopped before reaching outside the scope (${what})`);
    this.name = 'OutsideStopped';
  }
}

/** What one statement's text says for the live filter: whether it writes, the tables it names and changes, and its marks. */
export interface StatementSeen {
  readonly write: boolean;
  /** It changes the schema: every table, and what later names mean. */
  readonly ddl: boolean;
  readonly read: TableSet;
  readonly written: TableSet;
  readonly marks: TextMarks;
}

/**
 * One connection's statements, judged by text against its schema (#4591): what a host's write notes
 * and its read recorder need of each statement it runs. A statement's text is almost always a constant,
 * so each answer is remembered (bounded). After a statement that changes the schema, `forget`.
 */
export class StatementTables {
  private schemaNow: ScopeSchema | null = null;
  private readonly seen = new Map<string, StatementSeen>();

  constructor(private readonly schemaRows: () => readonly SchemaRow[]) {}

  of(query: string): StatementSeen {
    let seen = this.seen.get(query);
    if (seen === undefined) {
      const write = isWriteStatement(query);
      const ddl = write && changesSchema(query);
      const schema = this.schema();
      seen = {
        write,
        ddl,
        read: tablesNamed(query, schema),
        written: ddl ? EVERY_TABLE : write ? tablesWritten(query, schema) : new Set<string>(),
        marks: textMarks(query, schema),
      };
      if (this.seen.size >= 512) this.seen.clear();
      this.seen.set(query, seen);
    }
    return seen;
  }

  schema(): ScopeSchema {
    this.schemaNow ??= schemaOf(this.schemaRows());
    return this.schemaNow;
  }

  forget(): void {
    this.schemaNow = null;
    this.seen.clear();
  }
}
