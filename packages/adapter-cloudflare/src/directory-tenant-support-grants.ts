/**
 * A tenant's support grants (`_substrat_support_grants`, D-92 Q3), as the units both stores run: the one
 * directory (`ControlPlaneDO`) and, for a tenant whose directory reads are cut over (K-68 step 3e,
 * `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. Half of the nineteenth family, beside
 * K-82's rollback copy (`copyMembershipIn`).
 *
 * The kernel's statements run here unchanged. The one thing they read that a tenant's object does not
 * hold is which team develops the app (`verticals.owner_tenant`, the registry's): the directory reads it
 * and hands it in (`owner`). A grant's app never changes, so the owner of that one app is all a unit needs.
 *
 * A refusal the kernel throws with a code is answered as data (`refused`), so the directory rethrows it
 * with its code: a code does not survive the hop from the object.
 */
import {
  giveSupportGrant,
  listSupportGrants,
  openSupportRead,
  revokeSupportGrant,
  type AppOwnerOf,
} from '@substrat-run/kernel';
import type { SupportGrantEntry, SupportGrantInput, SupportReadInput, SupportReadOpening, TenantId } from '@substrat-run/contracts';
import { auditedFindings, type LedgerAdminEntry, type LedgerStore } from './directory-tenant-ledgers.js';
import { touchedBy, type RowsOf } from './directory-touched-rows.js';
import { doRedactionSql } from './sql.js';

export const SUPPORT_GRANTS = '_substrat_support_grants';

/** The app a unit names and the team that develops it now, as the directory read it; null for no app row. */
export interface AppOwner {
  vertical: string;
  owner: string | null;
}

/** Only the one app the directory read: any other is answered as having no developer team. */
const ownerOfApp = (app: AppOwner | null): AppOwnerOf => (vertical) => (app && app.vertical === vertical ? app.owner : null);

/** One unit of the family, as the directory hands it to a cut-over tenant's object. */
export type SupportGrantOp =
  | { kind: 'give'; input: SupportGrantInput; grantedBy: string; at: string; app: AppOwner; audit: LedgerAdminEntry }
  | { kind: 'revoke'; grantId: string; revokedBy: string; at: string; audit: LedgerAdminEntry }
  /** `app`: the grant's app and its owner, read by the directory; null when the grant was not found to read. */
  | { kind: 'open'; input: SupportReadInput; now: string; app: AppOwner | null; audit: LedgerAdminEntry };

export type SupportGrantRefusal = { code: string; message: string };

export type SupportGrantOpResult = {
  supportGrant: SupportGrantEntry | SupportReadOpening | null;
  refused?: SupportGrantRefusal;
};

/** The family's reads of one tenant. */
export type SupportGrantRead =
  | { kind: 'list'; activeAt: string | null; limit: number | null }
  /** One grant's app, so the directory can read the app's owner before it opens a read under it. */
  | { kind: 'appOf'; grantId: string };

/** Run one op in the caller's transaction. */
export function runSupportGrantOp(store: LedgerStore, tenantId: string, op: SupportGrantOp): SupportGrantOpResult {
  const tenant = tenantId as TenantId;
  const own: RowsOf = { table: SUPPORT_GRANTS, where: 'tenant_id = ?', params: [tenantId] };
  try {
    switch (op.kind) {
      case 'give':
        // The give prunes this tenant's ended grants too: every row of the tenant's that changed is named.
        return {
          supportGrant: touchedBy(store, [own], () =>
            auditedFindings(store, op.audit, (sql, write) => giveSupportGrant(sql, tenant, op.input, op.grantedBy, op.at, write, ownerOfApp(op.app)))),
        };
      case 'revoke':
        return {
          supportGrant:
            touchedBy(store, [{ table: SUPPORT_GRANTS, where: 'tenant_id = ? AND id = ?', params: [tenantId, op.grantId] }], () =>
              auditedFindings(store, op.audit, (sql, write) => revokeSupportGrant(sql, tenant, op.grantId, op.revokedBy, op.at, write))) ?? null,
        };
      case 'open':
        if (op.input.tenantId !== tenantId) throw new Error(`a support read of ${op.input.tenantId} is not ${tenantId}'s`);
        // Writes no grant: only the read's admin row, in the granting tenant.
        return { supportGrant: auditedFindings(store, op.audit, (sql, write) => openSupportRead(sql, op.input, op.now, write, ownerOfApp(op.app))) };
      default:
        throw new Error(`unknown support grant op ${(op as { kind: string }).kind}`);
    }
  } catch (err) {
    // The kernel refuses before it writes: answered as data, so the directory rethrows it with its code.
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string') return { supportGrant: null, refused: { code, message: (err as Error).message } };
    throw err;
  }
}

export function runSupportGrantRead(sql: SqlStorage, tenantId: string, q: SupportGrantRead): SupportGrantEntry[] | string | null {
  switch (q.kind) {
    case 'list':
      return listSupportGrants(doRedactionSql(sql), tenantId as TenantId, q.activeAt ?? undefined, q.limit ?? undefined);
    case 'appOf':
      return (sql.exec(`SELECT vertical FROM ${SUPPORT_GRANTS} WHERE tenant_id = ? AND id = ?`, tenantId, q.grantId).toArray()[0]?.['vertical'] as string | undefined) ?? null;
    default:
      throw new Error(`unknown support grant read ${(q as { kind: string }).kind}`);
  }
}
