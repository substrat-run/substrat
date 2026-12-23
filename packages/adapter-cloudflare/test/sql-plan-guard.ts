/**
 * K-68 step A1: what a statement costs is decided by its plan, and a plan that reads a whole table to
 * answer a question about a page is the bug that cost 60 USD a day on 2026-12-19 (#4927): two
 * `ORDER BY … LIMIT` reads with no index for the order, run on every apply. This is the measuring half,
 * shared by `directory-query-plans.test.ts` and the budget in `directory-apply-budget.test.ts`. Harness
 * code: it wraps a Durable Object's `sql.exec` to record what the object runs, then asks SQLite for the
 * plan of each distinct statement it saw.
 */
import { runInDurableObject } from 'cloudflare:test';

/** One statement an object ran, with the bindings of the first run (a plan needs something to bind). */
export interface SeenStatement {
  component: string;
  query: string;
  bindings: unknown[];
}

/** A place a scenario records into, and the object each statement ran in (a plan is asked of that object's schema). */
export class SqlWatch {
  readonly seen: (SeenStatement & { stub: DurableObjectStub })[] = [];
  private readonly undo: (() => void)[] = [];

  /** Record every statement `stub`'s object runs, until `release`. Resolves once the object is wrapped. */
  async watch(component: string, stub: DurableObjectStub): Promise<void> {
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const exec = sql.exec.bind(sql);
      sql.exec = ((query: string, ...bindings: unknown[]) => {
        this.seen.push({ component, query, bindings, stub });
        return exec(query, ...bindings);
      }) as typeof sql.exec;
      this.undo.push(() => {
        sql.exec = exec;
      });
    });
  }

  /** Put every wrapped object back. */
  release(): void {
    for (const undo of this.undo) undo();
    this.undo.length = 0;
  }
}

/** The statement with its whitespace collapsed, which is how two runs of one statement are one. */
export const normalized = (query: string): string => query.replace(/\s+/g, ' ').trim();

export interface PlannedStatement {
  component: string;
  query: string;
  /** SQLite's `EXPLAIN QUERY PLAN` `detail` column, one entry per step. */
  plan: string[];
}

/** Statements that are no read or write of a table (schema, pragma, transaction control): there is no plan to judge. */
const NO_PLAN = /^(CREATE|ALTER|DROP|PRAGMA|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|EXPLAIN|VACUUM)\b/i;

/** The distinct statements a watch saw, planned each by the object that ran it. */
export async function planned(watch: SqlWatch): Promise<{ plans: PlannedStatement[]; unplannable: { component: string; query: string; error: string }[] }> {
  const distinct = new Map<string, SqlWatch['seen'][number]>();
  for (const s of watch.seen) {
    const key = `${s.component}\u0000${normalized(s.query)}`;
    if (!distinct.has(key) && !NO_PLAN.test(normalized(s.query))) distinct.set(key, s);
  }
  const plans: PlannedStatement[] = [];
  const unplannable: { component: string; query: string; error: string }[] = [];
  for (const s of distinct.values()) {
    await runInDurableObject(s.stub, (_instance, state) => {
      const sql = state.storage.sql;
      // Planned through the unwrapped call's twin: EXPLAIN is itself recorded if the wrap is still on, and harmless.
      try {
        const rows = sql.exec(`EXPLAIN QUERY PLAN ${s.query}`, ...s.bindings).toArray() as { detail: string }[];
        plans.push({ component: s.component, query: normalized(s.query), plan: rows.map((r) => String(r.detail)) });
      } catch (err) {
        unplannable.push({ component: s.component, query: normalized(s.query), error: String((err as Error).message ?? err) });
      }
    });
  }
  return { plans, unplannable };
}

/**
 * A read a `LIMIT` stops: an ordered read with no sort step, so its first page is the first rows of an
 * index or of the table, and the read ends when the page is full. It is bounded by its page only when no
 * filter can reject rows on the way, so the one `WHERE` allowed is the backfill's own constant (`((1))`,
 * "every row of this table belongs to the owner") with the owner test it adds after.
 */
function stoppedByLimit(query: string, plan: string[]): boolean {
  if (plan.some((step) => /USE TEMP B-TREE/.test(step))) return false;
  if (!/(\sORDER BY\s[^()]*)?\sLIMIT\s(\?|\d+)\s*$/i.test(query)) return false;
  const where = /\sWHERE\s(.*?)(?:\sORDER BY\s|\sLIMIT\s)/i.exec(query)?.[1];
  return where === undefined || /^\(\(1\)\) AND \? IN \('registry'(?:, 'tenant:' \|\| t\."\w+")?\)$/.test(where);
}

/**
 * A shape whose plan is not the same everywhere: `(a, b) IN (SELECT …)`. workerd as the suites run it searches
 * the key for each row of the list; the SQLite Cloudflare runs SCANs the whole outer table instead, so the
 * tombstone prune read every version row on every apply in production and passed every local test. No local
 * plan shows it, so the shape itself is refused: read the page, then write by key.
 */
const PLANNED_DIFFERENTLY = /\([^()]*,[^()]*\)\s+(?:NOT\s+)?IN\s*\(\s*SELECT\b/i;

/**
 * A step that reads every row of a table, or sorts rows no index has put in order. `SCAN <table>`
 * (or its alias) reads the whole table; through an index it is still a scan, since only `SEARCH`
 * narrows. Not it: a scan of what is no stored table (a recursive CTE's working set, a table function,
 * a constant row, a subquery whose own steps are listed beside it), of the schema, or one a `LIMIT` ends
 * ({@link stoppedByLimit}).
 */
export function offendingSteps({ query, plan }: Pick<PlannedStatement, 'query' | 'plan'>): string[] {
  const ctes = new Set([...query.matchAll(/\b([A-Za-z_]\w*)\s*(?:\([^)]*\))?\s+AS\s*(?:NOT\s+MATERIALIZED\s*)?\(/gi)].map((m) => m[1]!));
  // A one-row insert reads nothing: what its plan names is the programs of the triggers it fires, judged
  // where they are written (the statements they run are not this one).
  if (/^INSERT INTO [^ ]+ \([^)]*\) VALUES \(/i.test(query)) return [];
  if (PLANNED_DIFFERENTLY.test(query)) return ['(a, b) IN (SELECT …): a SCAN on Cloudflare, whatever the plan is here'];
  const bounded = stoppedByLimit(query, plan);
  return plan.filter((step) => {
    if (/USE TEMP B-TREE FOR ORDER BY/.test(step)) return true;
    const scan = /^SCAN (?:TABLE )?(\S+)/.exec(step);
    if (!scan) return false;
    const source = scan[1]!;
    if (source === 'CONSTANT' || source === 'SUBQUERY' || source === 'sqlite_master' || ctes.has(source) || /^(json_each|json_tree|pragma_)/.test(source)) return false;
    return !bounded;
  });
}
