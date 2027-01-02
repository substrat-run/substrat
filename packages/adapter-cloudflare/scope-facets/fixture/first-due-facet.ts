/**
 * K-69: the facet's code for the first-due suite (`first-due.test.ts`): the scope class in facet mode
 * over the app `first-due-module.ts` declares, the shape the object form's first-due suite runs
 * (`test/cadence-due.test.ts`), with the default grace before a first attempt is the alarm's
 * (`EXECUTOR_FIRST_ATTEMPT_GRACE_MS`): a facet takes no option for it.
 * Bundled by the suite's config into one text module the supervisor (`FirstDueFacetScopeDO`) loads
 * inert. The probes are the fixture's, never a vertical's: they read and write the facet's own storage,
 * which no test reaches otherwise, since `runInDurableObject` on the supervisor reaches the
 * supervisor's.
 */
import { FIRST_DUE_MODULES } from './first-due-module.js';
import { defineScopeFacet } from '../../src/scope-do.js';

const Base = defineScopeFacet(FIRST_DUE_MODULES, {});

export class ScopeFacet extends Base {
  /** Drawn when this object is constructed: a new value means the facet was evicted or restarted. */
  readonly instance = crypto.randomUUID();

  constructor(ctx: DurableObjectState, env: never) {
    super(ctx, env);
    // The tripwire of `unarmed-calls.test.ts`: every write made while the call making it has not armed the alarm.
    const scope = ctx.id.toString();
    const note = (write: string) => UNARMED_WRITES.set(scope, [...(UNARMED_WRITES.get(scope) ?? []), write]);
    const unarmed = () => (this as unknown as { unarmedCall: boolean }).unarmedCall;
    const sql = ctx.storage.sql as unknown as { exec: (q: string, ...b: unknown[]) => { rowsWritten: number } };
    const exec = sql.exec.bind(sql);
    sql.exec = (q, ...b) => {
      const cursor = exec(q, ...b);
      if (unarmed() && cursor.rowsWritten > 0) note(q);
      return cursor;
    };
    const storage = ctx.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const method of ['put', 'delete'] as const) {
      const original = storage[method]!.bind(ctx.storage);
      storage[method] = (...a: unknown[]) => {
        if (unarmed()) note(`${method} ${String(a[0])}`);
        return original(...a);
      };
    }
  }

  /** The tripwire's finds for this scope, over every start of its facet. */
  async fixtureUnarmedWrites(): Promise<string[]> {
    return UNARMED_WRITES.get(this.ctx.id.toString()) ?? [];
  }

  async fixtureInstance(): Promise<string> {
    return this.instance;
  }

  /** One statement on the facet's own SQLite, its rows. */
  async fixtureSql(query: string, params: unknown[]): Promise<Record<string, unknown>[]> {
    return this.ctx.storage.sql.exec(query, ...params).toArray() as Record<string, unknown>[];
  }

  async fixtureGet(key: string): Promise<unknown> {
    return (await this.ctx.storage.get(key)) ?? null;
  }

  async fixturePut(key: string, value: unknown): Promise<void> {
    await this.ctx.storage.put(key, value);
  }

  /** What a commit does after it (`noteFirstAttemptDue`), for a test whose event it planted itself. */
  async fixtureNoteFirstAttemptDue(): Promise<void> {
    await (this as unknown as { noteFirstAttemptDue(): Promise<void> }).noteFirstAttemptDue();
  }

  /**
   * Count every write this facet makes from here on, per table, as the object form's budget counts its
   * scope's (`test/cadence-due.test.ts`, `tallied`): each SQL statement's `rowsWritten` (index entries
   * included) under the table it names, each key a storage `put` or `delete` touches under `kv`.
   */
  async fixtureTally(): Promise<void> {
    const tally: Record<string, number> = {};
    TALLIES.set(this.instance, tally);
    const add = (table: string, n: number) => {
      if (n > 0) tally[table] = (tally[table] ?? 0) + n;
    };
    const storage = this.ctx.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
    const sql = this.ctx.storage.sql as unknown as { exec: (q: string, ...b: unknown[]) => { rowsWritten: number } };
    const exec = sql.exec.bind(sql);
    sql.exec = (q, ...b) => {
      const cursor = exec(q, ...b);
      const table = /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM|REPLACE\s+INTO)\s+(\w+)/i.exec(q)?.[1];
      // Read once the statement has run: a cursor counts its rows as they are stepped.
      if (table) queueMicrotask(() => add(table, cursor.rowsWritten));
      return cursor;
    };
    for (const method of ['put', 'delete'] as const) {
      const original = storage[method]!.bind(this.ctx.storage);
      storage[method] = (key: unknown, ...rest: unknown[]) => {
        add('kv', typeof key === 'string' ? 1 : Array.isArray(key) ? key.length : Object.keys(key as object).length);
        return original(key, ...rest);
      };
    }
  }

  async fixtureTallyOf(): Promise<Record<string, number>> {
    return { ...TALLIES.get(this.instance) };
  }
}

/** Each instance's tally (`fixtureTally`), in this isolate. */
const TALLIES = new Map<string, Record<string, number>>();

/** Each scope's unarmed writes (`fixtureUnarmedWrites`), in this isolate. */
const UNARMED_WRITES = new Map<string, string[]>();
