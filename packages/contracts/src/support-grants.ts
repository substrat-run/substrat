import { z } from 'zod';
import { instant, tenantId } from './ids.js';
import { traceIdSchema } from './trace.js';

/**
 * A support grant (D-92 Q3; target-architecture §11): a tenant's admin lets ONE app's developer
 * read the tenant's traces for a while. The developer is the team that owns the app
 * (`verticals.owner_tenant`), recorded on the grant as `granteeTenantId` when it is given, and
 * still required to own the app when a read is made. A read under it is narrowed to that app's
 * scopes in the granting tenant, to a trace whose time lies inside `[readsFrom, expiresAt)`, and
 * to while the grant is live. Giving, revoking and every read are rows in the granting tenant's
 * admin log.
 *
 * A grant is never the default and never open-ended: it ends on its own at `expiresAt`, at most
 * `SUPPORT_GRANT_MAX_DAYS` after it was given, and reaches back at most
 * `SUPPORT_GRANT_REACH_BACK_DAYS` before it.
 */

/** The longest a support grant may last from when it is given. */
export const SUPPORT_GRANT_MAX_DAYS = 7;
/** How far before it was given a support grant may reach: a trace older than this is never readable under it. */
export const SUPPORT_GRANT_REACH_BACK_DAYS = 7;
/** How long a grant row is kept after it ended (expired or revoked); its history stays in the admin log. */
export const SUPPORT_GRANT_KEEP_DAYS = 30;

/** An app's slug, as `verticals.slug` holds it. */
const appSlug = z.string().min(1).max(200);

export const supportGrantInput = z
  .object({
    /** The app whose developer may read. */
    vertical: appSlug,
    /** The earliest trace time readable under the grant. */
    readsFrom: instant,
    /** When the grant ends on its own. */
    expiresAt: instant,
    /** Why the tenant is giving it: the support case, in the admin's words. */
    reason: z.string().trim().min(1).max(500),
  })
  .strict()
  .refine((g) => g.readsFrom < g.expiresAt, { message: 'readsFrom must be before expiresAt', path: ['readsFrom'] });
export type SupportGrantInput = z.infer<typeof supportGrantInput>;

export const supportGrantEntry = z.object({
  id: z.string().min(1),
  /** The tenant that gave the grant, whose traces it reads. */
  tenantId,
  vertical: appSlug,
  /** The team that owned the app when the grant was given. */
  granteeTenantId: tenantId,
  readsFrom: instant,
  expiresAt: instant,
  reason: z.string(),
  grantedBy: z.string(),
  grantedAt: instant,
  revokedAt: instant.nullable(),
  revokedBy: z.string().nullable(),
});
export type SupportGrantEntry = z.infer<typeof supportGrantEntry>;

/**
 * Why a read under a grant was refused. A grant another team holds, or none, is `unknown` alike:
 * the answer never confirms that a tenant gave a grant to someone else.
 */
export const supportReadRefusal = z.enum([
  'unknown',
  'revoked',
  'expired',
  /** The app is no longer the grantee team's. */
  'not-the-developer',
  /** The trace's time is outside `[readsFrom, expiresAt)`. */
  'outside-window',
]);
export type SupportReadRefusal = z.infer<typeof supportReadRefusal>;

/** What a read under a grant opens: the grant, or why not. */
export type SupportReadOpening = { ok: true; grant: SupportGrantEntry } | { ok: false; refusal: SupportReadRefusal };

/** One read under a grant, as its admin-log row records it in the granting tenant. */
export const supportReadInput = z
  .object({
    /** The tenant that gave the grant: a read is always answered within that one tenant. */
    tenantId,
    grantId: z.string().min(1),
    /** The reader's team: the caller's own tenant, never one the caller names. */
    granteeTenantId: tenantId,
    /** The trace read. Only ids go in the row, never content. */
    traceId: traceIdSchema,
    /** The trace's time, which must lie inside the grant's window. */
    at: instant,
  })
  .strict();
export type SupportReadInput = z.infer<typeof supportReadInput>;
