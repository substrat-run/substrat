import {
  SUPPORT_GRANT_KEEP_DAYS,
  SUPPORT_GRANT_MAX_DAYS,
  SUPPORT_GRANT_REACH_BACK_DAYS,
  substratError,
  supportGrantEntry,
  type SupportGrantEntry,
  type SupportGrantInput,
  type SupportReadInput,
  type SupportReadOpening,
  type TenantId,
} from '@substrat-run/contracts';
import { ulid } from './ulid.js';
import type { RedactionSql } from './subject-redaction.js';
import { assertRowLimit } from './retention.js';

/**
 * Support grants (D-92 Q3; target-architecture §11), as statements both adapters run against their
 * directory: the SQLite host over better-sqlite3, the hosted one inside `ControlPlaneDO`. The shape
 * is the findings rules' (`findings.ts`): every change hands its admin row to `audit` inside its own
 * statements, so the adapter that runs them in one unit commits the change and its row together.
 *
 * A grant is given by a tenant to ONE app. Its grantee is the team that owns the app when it is
 * given (`verticals.owner_tenant`), and a read requires that team to own the app still. A read is
 * opened by `openSupportRead`, which judges the grant and writes the read's admin row in the
 * granting tenant in the same unit: there is no way to be told "yes" without the row.
 *
 * The table stays bounded: at most `SUPPORT_GRANT_LIVE_MAX` live grants per tenant, and a grant
 * that ended more than `SUPPORT_GRANT_KEEP_DAYS` ago is deleted when the tenant next gives one.
 * The admin log keeps every grant's story.
 */
export const SUPPORT_GRANTS_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_support_grants (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    vertical TEXT NOT NULL,
    grantee_tenant_id TEXT NOT NULL,
    reads_from TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    reason TEXT NOT NULL,
    granted_by TEXT NOT NULL,
    granted_at TEXT NOT NULL,
    revoked_at TEXT,
    revoked_by TEXT
  );
  CREATE INDEX IF NOT EXISTS _substrat_support_grants_tenant ON _substrat_support_grants (tenant_id, granted_at);
`;

/** The most grants one tenant may hold live at once. */
export const SUPPORT_GRANT_LIVE_MAX = 20;
/** How many ended grants one give deletes at most. */
const PRUNE_PER_GIVE = 50;

const COLUMNS =
  'id, tenant_id, vertical, grantee_tenant_id, reads_from, expires_at, reason, granted_by, granted_at, revoked_at, revoked_by';

interface Row {
  id: string;
  tenant_id: string;
  vertical: string;
  grantee_tenant_id: string;
  reads_from: string;
  expires_at: string;
  reason: string;
  granted_by: string;
  granted_at: string;
  revoked_at: string | null;
  revoked_by: string | null;
}

const entryOf = (r: Row): SupportGrantEntry =>
  supportGrantEntry.parse({
    id: r.id,
    tenantId: r.tenant_id,
    vertical: r.vertical,
    granteeTenantId: r.grantee_tenant_id,
    readsFrom: r.reads_from,
    expiresAt: r.expires_at,
    reason: r.reason,
    grantedBy: r.granted_by,
    grantedAt: r.granted_at,
    revokedAt: r.revoked_at,
    revokedBy: r.revoked_by,
  });

/** The admin row a support-grant change or read writes: `recordAdmin`'s action, target, before and after. */
export interface SupportGrantAudit {
  action: 'giveSupportGrant' | 'revokeSupportGrant' | 'readUnderSupportGrant';
  target: { tenantId: TenantId; vertical: string | null };
  before: unknown;
  after: unknown;
}

/**
 * The team that develops `vertical` now (`verticals.owner_tenant`), or null for none. A store that
 * holds the app's row reads it (`appOwnerIn`, the default); one that does not, a tenant's own
 * directory object (K-68), is handed the answer by the store that does.
 */
export type AppOwnerOf = (vertical: string) => string | null;

/** The owner as `sql`'s own `verticals` row names it. */
export const appOwnerIn =
  (sql: RedactionSql): AppOwnerOf =>
  (vertical) =>
    ((sql('SELECT owner_tenant FROM verticals WHERE slug = ?', [vertical]) as { owner_tenant: string | null }[])[0]?.owner_tenant ?? null);

const dayMs = 86_400_000;
const shift = (at: string, days: number): string => new Date(Date.parse(at) + days * dayMs).toISOString();

/**
 * A grant's window, judged against `at`, the instant it is given: it ends in the future and within
 * `SUPPORT_GRANT_MAX_DAYS`, and reaches back at most `SUPPORT_GRANT_REACH_BACK_DAYS`. Exported for a
 * host whose store sits behind an RPC hop and must refuse with its code before the hop.
 */
export function assertSupportGrantWindow(input: Pick<SupportGrantInput, 'readsFrom' | 'expiresAt'>, at: string): void {
  if (!(input.expiresAt > at)) throw substratError('validation_failed', 'a support grant must end in the future');
  if (input.expiresAt > shift(at, SUPPORT_GRANT_MAX_DAYS)) {
    throw substratError('validation_failed', `a support grant lasts at most ${SUPPORT_GRANT_MAX_DAYS} days`);
  }
  if (!(input.readsFrom < input.expiresAt)) throw substratError('validation_failed', 'a support grant must start reading before it ends');
  if (input.readsFrom < shift(at, -SUPPORT_GRANT_REACH_BACK_DAYS)) {
    throw substratError('validation_failed', `a support grant reaches back at most ${SUPPORT_GRANT_REACH_BACK_DAYS} days`);
  }
}

/**
 * Give one app's developer a time-bound read of `tenantId`'s traces. Refused when the window is out
 * of bounds, when the tenant has no scope of the app, when the app has no developer team other than
 * the tenant itself (a team reads its own traces already), and when the tenant already holds
 * `SUPPORT_GRANT_LIVE_MAX` live grants.
 */
export function giveSupportGrant(
  sql: RedactionSql,
  tenantId: TenantId,
  input: SupportGrantInput,
  grantedBy: string,
  at: string,
  audit: (row: SupportGrantAudit) => void,
  ownerOf: AppOwnerOf = appOwnerIn(sql),
): SupportGrantEntry {
  assertSupportGrantWindow(input, at);
  const installed = sql(
    `SELECT 1 AS one FROM scopes WHERE tenant_id = ? AND vertical = ? AND status NOT IN ('archived', 'reaped') LIMIT 1`,
    [tenantId, input.vertical],
  );
  if (installed.length === 0) throw substratError('not_found', `this team has no app '${input.vertical}' to give support access to`);
  const grantee = ownerOf(input.vertical);
  if (grantee === null) throw substratError('validation_failed', `the app '${input.vertical}' has no developer team to give support access to`);
  if (grantee === tenantId) throw substratError('validation_failed', 'this team develops the app, and reads its own traces already');
  const [live] = sql(
    'SELECT COUNT(*) AS n FROM _substrat_support_grants WHERE tenant_id = ? AND revoked_at IS NULL AND expires_at > ?',
    [tenantId, at],
  ) as { n: number }[];
  if ((live?.n ?? 0) >= SUPPORT_GRANT_LIVE_MAX) {
    throw substratError('conflict', `a team holds at most ${SUPPORT_GRANT_LIVE_MAX} live support grants; revoke one first`);
  }
  // Bounded: grants of this tenant that ended past the keep window. Revoked rows end at `revoked_at`,
  // which is never after `expires_at`.
  sql(
    `DELETE FROM _substrat_support_grants WHERE rowid IN (
       SELECT rowid FROM _substrat_support_grants
        WHERE tenant_id = ? AND COALESCE(revoked_at, expires_at) < ?
        ORDER BY granted_at LIMIT ?)`,
    [tenantId, shift(at, -SUPPORT_GRANT_KEEP_DAYS), PRUNE_PER_GIVE],
  );
  const [row] = sql(
    `INSERT INTO _substrat_support_grants (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL) RETURNING ${COLUMNS}`,
    [ulid(), tenantId, input.vertical, grantee, input.readsFrom, input.expiresAt, input.reason, grantedBy, at],
  ) as Row[];
  const grant = entryOf(row!);
  audit({ action: 'giveSupportGrant', target: { tenantId, vertical: grant.vertical }, before: null, after: grant });
  return grant;
}

/**
 * End one of `tenantId`'s grants now. Undefined for a grant the tenant does not hold. A grant that
 * has already ended is returned as it is, and nothing is written.
 */
export function revokeSupportGrant(
  sql: RedactionSql,
  tenantId: TenantId,
  grantId: string,
  revokedBy: string,
  at: string,
  audit: (row: SupportGrantAudit) => void,
): SupportGrantEntry | undefined {
  const [existing] = sql(`SELECT ${COLUMNS} FROM _substrat_support_grants WHERE tenant_id = ? AND id = ?`, [tenantId, grantId]) as Row[];
  if (!existing) return undefined;
  if (existing.revoked_at !== null || existing.expires_at <= at) return entryOf(existing);
  const [after] = sql(
    `UPDATE _substrat_support_grants SET revoked_at = ?, revoked_by = ? WHERE id = ? RETURNING ${COLUMNS}`,
    [at, revokedBy, grantId],
  ) as Row[];
  const grant = entryOf(after!);
  audit({
    action: 'revokeSupportGrant',
    target: { tenantId, vertical: grant.vertical },
    before: { id: grantId, revokedAt: null, expiresAt: grant.expiresAt },
    after: { id: grantId, revokedAt: grant.revokedAt },
  });
  return grant;
}

/** `tenantId`'s grants, newest first; `activeAt` keeps those live at that instant. */
export function listSupportGrants(sql: RedactionSql, tenantId: TenantId, activeAt?: string, limit = 100): SupportGrantEntry[] {
  const where = ['tenant_id = ?'];
  const params: (string | number)[] = [tenantId];
  if (activeAt !== undefined) {
    where.push('revoked_at IS NULL AND expires_at > ?');
    params.push(activeAt);
  }
  params.push(assertRowLimit('limit', limit));
  return (
    sql(
      `SELECT ${COLUMNS} FROM _substrat_support_grants WHERE ${where.join(' AND ')} ORDER BY granted_at DESC, id DESC LIMIT ?`,
      params,
    ) as Row[]
  ).map(entryOf);
}

/**
 * Judge one read under a grant, at `now`, and on a yes write its admin row in the granting tenant
 * in the same unit. The grant must be held by the reader's team (`granteeTenantId`, the caller's own
 * tenant), not revoked, not expired, its app still owned by that team, and the trace's time inside
 * `[readsFrom, expiresAt)`. A grant another team holds reads as `unknown`, as no grant does. A
 * refusal reads nothing and writes nothing.
 */
export function openSupportRead(
  sql: RedactionSql,
  input: SupportReadInput,
  now: string,
  audit: (row: SupportGrantAudit) => void,
  ownerOf: AppOwnerOf = appOwnerIn(sql),
): SupportReadOpening {
  const [row] = sql(`SELECT ${COLUMNS} FROM _substrat_support_grants WHERE id = ? AND tenant_id = ? AND grantee_tenant_id = ?`, [
    input.grantId,
    input.tenantId,
    input.granteeTenantId,
  ]) as Row[];
  if (!row) return { ok: false, refusal: 'unknown' };
  if (row.revoked_at !== null) return { ok: false, refusal: 'revoked' };
  if (row.expires_at <= now) return { ok: false, refusal: 'expired' };
  if (ownerOf(row.vertical) !== row.grantee_tenant_id) return { ok: false, refusal: 'not-the-developer' };
  if (input.at < row.reads_from || input.at >= row.expires_at) return { ok: false, refusal: 'outside-window' };
  const grant = entryOf(row);
  audit({
    action: 'readUnderSupportGrant',
    target: { tenantId: grant.tenantId, vertical: grant.vertical },
    before: null,
    after: { grantId: grant.id, granteeTenantId: grant.granteeTenantId, traceId: input.traceId, at: input.at },
  });
  return { ok: true, grant };
}
