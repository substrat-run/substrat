import type { ScopeId, TenantId } from '@substrat-run/contracts';
import type { ScopeScriptCopy } from './scope-host.js';

/**
 * #5265: what the directory holds of some script names, read by name rather than tenant by tenant. The
 * deleted-app script guard (control-plane-api's `deleted-app-scripts.ts`) asks it, once and again
 * immediately before each delete, so it reads a fixed number of times whatever the number of tenants.
 *
 * Every statement is answered by an index ({@link SCRIPT_HOLDS_INDEX_DDL}) and is bounded by `limit`; a
 * statement that fills it is refused rather than answered short, since a short answer could judge a held
 * script free.
 */

/**
 * The indexes the read is answered by, on both adapters' directories. Run after the directory's columns
 * are ensured: `scopes.serving_ref` and the `app_environments` columns are ALTERed onto older tables.
 * The earlier-majors index is partial and covering: only a listed app's environment has earlier majors.
 */
export const SCRIPT_HOLDS_INDEX_DDL: readonly string[] = [
  'CREATE INDEX IF NOT EXISTS scopes_serving_ref ON scopes (serving_ref)',
  'CREATE INDEX IF NOT EXISTS scopes_vertical ON scopes (vertical)',
  'CREATE INDEX IF NOT EXISTS scope_script_copies_script ON scope_script_copies (script_ref)',
  'CREATE INDEX IF NOT EXISTS app_environments_serving_ref ON app_environments (serving_ref)',
  'CREATE INDEX IF NOT EXISTS app_environments_earlier_majors ON app_environments (earlier_majors) WHERE earlier_majors IS NOT NULL',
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
  copies: Pick<ScopeScriptCopy, 'tenantId' | 'scopeId' | 'scriptRef' | 'state'>[];
  /** Each of the names some app environment, in any tenant, serves from or records as an earlier major's. */
  environmentRefs: string[];
}

/** A directory's SQL, as each adapter runs it: the rows of one statement. */
export type ScriptHoldsSql = (sql: string, ...params: (string | number)[]) => Record<string, unknown>[];

interface ScopeHoldRow { scope_id: string; tenant_id: string; status: string; serving_ref: string | null; vertical: string | null }

const SCOPE_HOLD_COLUMNS = 'scope_id, tenant_id, status, serving_ref, vertical';

/**
 * Read what the directory holds of `refs` and of the app `vertical`. Five statements, each by index and
 * bounded by `limit`. Throws when a statement fills its page, and on more than {@link SCRIPT_HOLDS_MAX_REFS}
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

  const copies = page<{ tenant_id: string; scope_id: string; script_ref: string; state: ScopeScriptCopy['state'] }>(
    'copy-ledger entries naming the scripts',
    `SELECT tenant_id, scope_id, script_ref, state FROM scope_script_copies WHERE script_ref IN (${marks})`, ...refs,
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

  const held = new Set(refs);
  const environmentRefs = new Set<string>();
  for (const r of page<{ serving_ref: string }>('environments served from the scripts',
    `SELECT serving_ref FROM app_environments WHERE serving_ref IN (${marks})`, ...refs)) environmentRefs.add(r.serving_ref);
  for (const r of page<{ earlier_majors: string }>('environments with earlier majors',
    'SELECT earlier_majors FROM app_environments WHERE earlier_majors IS NOT NULL')) {
    let majors: unknown;
    try {
      majors = JSON.parse(r.earlier_majors);
    } catch {
      throw new Error('an environment records earlier majors that do not parse');
    }
    if (!Array.isArray(majors)) throw new Error('an environment records earlier majors that are not a list');
    for (const m of majors) {
      const ref = (m as { ref?: unknown } | null)?.ref;
      if (typeof ref === 'string' && held.has(ref)) environmentRefs.add(ref);
    }
  }

  return {
    scopes: [...scopes.values()].map((r) => ({
      id: r.scope_id as ScopeId, tenantId: r.tenant_id as TenantId, status: r.status, servingRef: r.serving_ref, vertical: r.vertical,
    })),
    copies: copies.map((c) => ({ tenantId: c.tenant_id as TenantId, scopeId: c.scope_id as ScopeId, scriptRef: c.script_ref, state: c.state })),
    environmentRefs: [...environmentRefs],
  };
}
