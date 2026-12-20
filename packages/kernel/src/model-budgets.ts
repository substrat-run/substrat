/**
 * D-101: an app's daily model budget as the directory holds it, shared by both adapters. One row per
 * `(tenant, app)` that has a figure, so the table is bounded by the apps a tenant runs, never by time:
 * the standing figure staff set, and a temporary raise with its end.
 *
 * A raise past its end reads as none, and is cleared on the next read or write of its row (no alarm,
 * D-79; nothing walks the table, K-69). A row left with neither figure is deleted. The default is not
 * here: a pair with no figure in force reads as `null`, and the deployment's default holds
 * (`modelGateDailyBytes` in contracts, which the exit and the control plane both read).
 */
import { instant, modelBudgetView, substratError, type ModelBudgetView } from '@substrat-run/contracts';
import type { SwitchSql } from './system-switch.js';

/** The directory's table, in each adapter's directory DDL. */
export const APP_MODEL_BUDGETS_DDL = `
  CREATE TABLE IF NOT EXISTS app_model_budgets (
    tenant_id      TEXT NOT NULL,
    app            TEXT NOT NULL,
    -- The figure staff set, in UTF-8 bytes a day; NULL for none, and the default holds.
    standing_bytes INTEGER,
    -- A raise and its end (ISO 8601), both set or both NULL. A raise past its end is cleared when the
    -- row is next read or written.
    raise_bytes    INTEGER,
    raise_until    TEXT,
    -- The platform actor whose credential last changed a figure, and when: the credential's actor,
    -- never a person. The admin log holds each change and names the member it was made for.
    set_by         TEXT NOT NULL,
    set_at         TEXT NOT NULL,
    PRIMARY KEY (tenant_id, app)
  );
`;

interface Row {
  standing_bytes: number | null;
  raise_bytes: number | null;
  raise_until: string | null;
}

/** No figure set: the default holds. */
const NO_FIGURE: ModelBudgetView = { bytesPerDay: null, standing: null, raise: null };

const viewOf = (row: Row | undefined): ModelBudgetView => {
  if (!row) return NO_FIGURE;
  const standing = row.standing_bytes === null ? null : Number(row.standing_bytes);
  const raise = row.raise_bytes === null || row.raise_until === null ? null : { bytesPerDay: Number(row.raise_bytes), until: row.raise_until };
  // Parsed on the way out, so a row a hand edit broke throws rather than budgets.
  return modelBudgetView.parse({ bytesPerDay: raise?.bytesPerDay ?? standing, standing, raise });
};

const same = (a: ModelBudgetView, b: ModelBudgetView): boolean =>
  a.standing === b.standing && a.raise?.bytesPerDay === b.raise?.bytesPerDay && a.raise?.until === b.raise?.until;

/**
 * Clear the pair's raise if it has ended by `at`, and delete a row left with no figure. Bookkeeping,
 * not a change anyone made: no admin row.
 */
function clearEnded(sql: SwitchSql, tenantId: string, app: string, at: string): void {
  sql.run('UPDATE app_model_budgets SET raise_bytes = NULL, raise_until = NULL WHERE tenant_id = ? AND app = ? AND raise_until <= ?', tenantId, app, at);
  sql.run('DELETE FROM app_model_budgets WHERE tenant_id = ? AND app = ? AND standing_bytes IS NULL AND raise_bytes IS NULL', tenantId, app);
}

const read = (sql: SwitchSql, tenantId: string, app: string): Row | undefined =>
  sql.all('SELECT standing_bytes, raise_bytes, raise_until FROM app_model_budgets WHERE tenant_id = ? AND app = ?', tenantId, app)[0] as Row | undefined;

/** The pair's budget at `at`, an ended raise cleared first. Run it in a transaction: it may write. */
export function modelBudgetIn(sql: SwitchSql, tenantId: string, app: string, at: string): ModelBudgetView {
  clearEnded(sql, tenantId, app, at);
  return viewOf(read(sql, tenantId, app));
}

/**
 * One change of a pair's budget, as `HostAdmin.setModelBudget` takes it: the body of the model-budget
 * `PUT`, whose rules on who may make which change are the route's.
 *
 * - `{ bytesPerDay, until }`: a raise until `until`, replacing the one in force.
 * - `{ bytesPerDay, until: null }`: the standing figure.
 * - `{ bytesPerDay: null }` (no `until`): the raise in force ends now.
 * - `{ bytesPerDay: null, until: null }`: the standing figure is cleared.
 */
export type ModelBudgetChange =
  | { readonly bytesPerDay: number; readonly until: string | null }
  | { readonly bytesPerDay: null; readonly until: null }
  | { readonly bytesPerDay: null; readonly until?: undefined };

/** What a change came to: the budget before and after, and whether anything changed. */
export interface ModelBudgetChanged {
  readonly before: ModelBudgetView;
  readonly after: ModelBudgetView;
  readonly changed: boolean;
}

/**
 * Make `change` at `at` by `actor`. An ended raise is cleared first, so `before` never holds one, and
 * a clear of what is not set changes nothing. Refuses a figure that is no whole positive number and a
 * raise that has already ended at `at` (`validation_failed`): how far ahead one may end is the
 * caller's rule. Run it in a transaction with its admin row, which is owed only when `changed`.
 */
export function setModelBudgetIn(sql: SwitchSql, input: {
  tenantId: string; app: string; change: ModelBudgetChange; actor: string; at: string;
}): ModelBudgetChanged {
  const { tenantId, app, change, actor, at } = input;
  let until: string | null = null;
  if (change.bytesPerDay !== null) {
    if (!Number.isSafeInteger(change.bytesPerDay) || change.bytesPerDay <= 0) {
      throw substratError('validation_failed', 'a model budget is a whole, positive number of bytes a day');
    }
    if (change.until !== null) {
      // Normalised as every stored instant is, so it compares with `at` as a time and not as text.
      const parsed = instant.safeParse(change.until);
      if (!parsed.success) throw substratError('validation_failed', `a raise ends at a date and time; '${change.until}' is neither`);
      if (parsed.data <= at) throw substratError('validation_failed', `a raise ends in the future, and ${parsed.data} has passed`);
      until = parsed.data;
    }
  }
  const before = modelBudgetIn(sql, tenantId, app, at);
  const [standing, raise] =
    change.bytesPerDay === null
      ? change.until === null ? [null, before.raise] : [before.standing, null]
      : until === null ? [change.bytesPerDay, before.raise] : [before.standing, { bytesPerDay: change.bytesPerDay, until }];
  const after = viewOf({ standing_bytes: standing, raise_bytes: raise?.bytesPerDay ?? null, raise_until: raise?.until ?? null });
  if (same(before, after)) return { before, after, changed: false };
  if (after.standing === null && after.raise === null) {
    sql.run('DELETE FROM app_model_budgets WHERE tenant_id = ? AND app = ?', tenantId, app);
  } else {
    sql.run(
      `INSERT INTO app_model_budgets (tenant_id, app, standing_bytes, raise_bytes, raise_until, set_by, set_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id, app) DO UPDATE SET standing_bytes = excluded.standing_bytes, raise_bytes = excluded.raise_bytes,
         raise_until = excluded.raise_until, set_by = excluded.set_by, set_at = excluded.set_at`,
      tenantId, app, after.standing, after.raise?.bytesPerDay ?? null, after.raise?.until ?? null, actor, at,
    );
  }
  return { before, after, changed: true };
}
