import type { ScopeId, TenantId } from '@substrat-run/contracts';
import type { ScopeScriptCopy } from './scope-host.js';

/**
 * #5265: what the directory holds of some script names, read by name rather than tenant by tenant. The
 * deleted-app script guard (control-plane-api's `deleted-app-scripts.ts`) asks it, once and again
 * immediately before each delete, so it reads a fixed number of times whatever the number of tenants.
 *
 * The statements by script name are answered by an index ({@link SCRIPT_HOLDS_INDEX_DDL}); every one is
 * bounded by `limit`, and a statement that fills it is refused rather than answered short, since a short
 * answer could judge a held script free.
 */

/**
 * The indexes the read is answered by, on both adapters' directories. Run after the directory's columns
 * are ensured: `scopes.serving_ref` was ALTERed onto older tables.
 *
 * Deliberately none on `scopes.vertical` (#5265). The directory never runs `ANALYZE`: an index on
 * `vertical` alone is taken over the tenant's own index by every lookup of one tenant's scopes of an app
 * (`productionHomeIn` and the rest), which then reads every install of the app, and one on
 * `(vertical, tenant_id)` turns a paged walk of one app in `scope_id` order into a read of all its installs
 * on every page. So the read's statement for the deleted app's own scopes scans `scopes`, once a read, as
 * every read of an app's scopes across tenants does today. The environments carry none either: their
 * statement is one scan of a table of a few rows a tenant's app.
 */
export const SCRIPT_HOLDS_INDEX_DDL: readonly string[] = [
  'CREATE INDEX IF NOT EXISTS scopes_serving_ref ON scopes (serving_ref)',
  'CREATE INDEX IF NOT EXISTS scope_script_copies_script ON scope_script_copies (script_ref)',
];

/** The most script names one read judges. */
export const SCRIPT_HOLDS_MAX_REFS = 20;

/** One scope a held script answers for. */
export interface ScriptHoldScope {
  id: ScopeId;
  tenantId: TenantId;
  status: string;
  servingRef: string | null;
  vertical: string | null;
}

/** What {@link scriptHoldsIn} answers. */
export interface ScriptHolds {
  /**
   * Every scope not reaped that is served from one of the names or is of `vertical`, and every scope, in
   * any status, of a copy below.
   */
  scopes: ScriptHoldScope[];
  /** Every copy-ledger entry, in any state and any tenant, that names one of the scripts. */
  copies: Pick<ScopeScriptCopy, 'tenantId' | 'scopeId' | 'scriptRef' | 'moveId' | 'state'>[];
  /** Each of the names some app environment, in any tenant, serves from or records as an earlier major's. */
  environmentRefs: string[];
}

/** A directory's SQL, as each adapter runs it: the rows of one statement. */
export type ScriptHoldsSql = (sql: string, ...params: (string | number)[]) => Record<string, unknown>[];

interface ScopeHoldRow { scope_id: string; tenant_id: string; status: string; serving_ref: string | null; vertical: string | null }

const SCOPE_HOLD_COLUMNS = 'scope_id, tenant_id, status, serving_ref, vertical';

/**
 * Read what the directory holds of `refs` and of the app `vertical`. Five statements, each bounded by
 * `limit`: three by index, one scan of `scopes` for the app's own, and one scan of the environments. Throws when a statement fills its page, and on more than {@link SCRIPT_HOLDS_MAX_REFS}
 * names: the caller keeps every script it judges.
 */
export function scriptHoldsIn(sql: ScriptHoldsSql, input: { refs: readonly string[]; vertical: string; limit: number }): ScriptHolds {
  const refs = [...new Set(input.refs)];
  if (refs.length === 0 || refs.length > SCRIPT_HOLDS_MAX_REFS) {
    throw new Error(`a script-holds read judges 1 to ${SCRIPT_HOLDS_MAX_REFS} names, not ${refs.length}`);
  }
  const limit = input.limit;
  if (!Number.isInteger(limit) || limit < 1) throw new Error(`a script-holds read takes a positive limit, not ${limit}`);
  const marks = refs.map(() => '?').join(', ');
  const page = <T>(what: string, statement: string, ...params: (string | number)[]): T[] => {
    const rows = sql(`${statement} LIMIT ?`, ...params, limit) as unknown as T[];
    if (rows.length >= limit) throw new Error(`the directory holds ${limit} or more ${what}; read no further`);
    return rows;
  };

  const copies = page<{ tenant_id: string; scope_id: string; script_ref: string; move_id: string; state: ScopeScriptCopy['state'] }>(
    'copy-ledger entries naming the scripts',
    `SELECT tenant_id, scope_id, script_ref, move_id, state FROM scope_script_copies WHERE script_ref IN (${marks})`, ...refs,
  );
  const scopes = new Map<string, ScopeHoldRow>();
  const add = (rows: ScopeHoldRow[]) => { for (const r of rows) scopes.set(`${r.tenant_id}/${r.scope_id}`, r); };
  add(page('scopes served from the scripts',
    `SELECT ${SCOPE_HOLD_COLUMNS} FROM scopes WHERE serving_ref IN (${marks}) AND status <> 'reaped'`, ...refs));
  add(page('scopes of the app',
    `SELECT ${SCOPE_HOLD_COLUMNS} FROM scopes WHERE vertical = ? AND status <> 'reaped'`, input.vertical));
  add(page('scopes with a copy on the scripts',
    `SELECT ${SCOPE_HOLD_COLUMNS} FROM scopes
     WHERE scope_id IN (SELECT scope_id FROM scope_script_copies WHERE script_ref IN (${marks}))`, ...refs));

  // One statement over the environments, which hold a few rows a tenant's app and carry no index for it: an
  // environment's own script is named `<stem>_e<id>`, never a slug's name alone, so this guards a record.
  const held = new Set(refs);
  const environmentRefs = new Set<string>();
  for (const r of page<{ serving_ref: string | null; earlier_majors: string | null }>('environments serving from the scripts or recording earlier majors',
    `SELECT serving_ref, earlier_majors FROM app_environments WHERE serving_ref IN (${marks}) OR earlier_majors IS NOT NULL`, ...refs)) {
    if (r.serving_ref !== null && held.has(r.serving_ref)) environmentRefs.add(r.serving_ref);
    if (r.earlier_majors === null) continue;
    let majors: unknown;
    try {
      majors = JSON.parse(r.earlier_majors);
    } catch {
      majors = null;
    }
    if (!Array.isArray(majors)) {
      // A record that does not read is a hold only where it may name one of the scripts: refused there, and
      // nowhere else, so one bad row does not keep every app's scripts.
      const text = r.earlier_majors;
      if (refs.some((ref) => text.includes(ref))) throw new Error('an environment records earlier majors naming the scripts that do not read as a list');
      continue;
    }
    for (const m of majors) {
      const ref = (m as { ref?: unknown } | null)?.ref;
      if (typeof ref === 'string' && held.has(ref)) environmentRefs.add(ref);
    }
  }

  return {
    scopes: [...scopes.values()].map((r) => ({
      id: r.scope_id as ScopeId, tenantId: r.tenant_id as TenantId, status: r.status, servingRef: r.serving_ref, vertical: r.vertical,
    })),
    copies: copies.map((c) => ({ tenantId: c.tenant_id as TenantId, scopeId: c.scope_id as ScopeId, scriptRef: c.script_ref, moveId: c.move_id, state: c.state })),
    environmentRefs: [...environmentRefs],
  };
}
