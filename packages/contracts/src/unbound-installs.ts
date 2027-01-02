import { z } from 'zod';
import { instant, scopeId, tenantId } from './ids.js';
import { scopeStatus } from './tenancy.js';

/**
 * `GET /unbound-installs`: the installs with no version bound, and what each one serves. Staff only, and a read.
 *
 * One page asks the directory for `limit` scopes and answers those among them that name an app and no version,
 * so a page can be short, or empty, and still have a `nextCursor`.
 */
export const UNBOUND_INSTALLS_PAGE_MAX = 100;

export const unboundInstallsQuery = z
  .object({
    vertical: z.string().min(1).optional(),
    status: z.array(scopeStatus).min(1).optional(),
    cursor: scopeId.optional(),
    limit: z.coerce.number().int().min(1).max(UNBOUND_INSTALLS_PAGE_MAX).default(UNBOUND_INSTALLS_PAGE_MAX),
  })
  .strict();
export type UnboundInstallsQuery = z.infer<typeof unboundInstallsQuery>;

/**
 * The script the platform's own calls to the install reach, if it is there to answer.
 * `its own script`: the one on the install's record. `the app's serving script by name`: none is on record, and
 * the app's name resolves to one (its serving script, or its prod version's while it has none). The router
 * dispatches a request to a script on record, and with none falls back to a static `VERTICAL_<SLUG>` binding of
 * its own, never to the app's name, so this says nothing of the install's own address.
 * `nothing`: the script is gone, or the app's name resolves to none. `not known`: a read failed, or this control
 * plane cannot tell; it is never answered as `nothing`.
 */
export const unboundInstallServes = z.enum(['its own script', "the app's serving script by name", 'nothing', 'not known']);
export type UnboundInstallServes = z.infer<typeof unboundInstallServes>;

/** What the app's name resolves to for the install today, were no script on its record. */
export const unboundInstallBySlug = z.discriminatedUnion('resolved', [
  /** `exists` is null where the dispatch namespace's scripts could not be listed. */
  z.object({ resolved: z.literal('script'), script: z.string().min(1), exists: z.boolean().nullable() }),
  z.object({ resolved: z.literal('nothing') }),
  z.object({ resolved: z.literal('not known') }),
]);
export type UnboundInstallBySlug = z.infer<typeof unboundInstallBySlug>;

/**
 * What the platform has on record of provisioning the install. A success is a reconcile receipt; a failure is a
 * row of the operation-failure ledger that names the scope. `recorded: false` does not say none ran: an install
 * with no version bound writes no receipt when it is installed, a failed first install names no scope, a refused
 * call (4xx) leaves no row, and the ledger is pruned. `recorded: null` is a read that failed.
 *
 * `failed` can be out of date: a reconcile that succeeds on an install reached by the app's name names no version
 * and writes no receipt, so nothing supersedes the failure row.
 */
export const unboundInstallProvision = z.object({
  recorded: z.boolean().nullable(),
  lastOutcome: z.enum(['succeeded', 'failed']).nullable(),
  /** When that outcome was recorded; null where nothing says. */
  at: instant.nullable(),
});
export type UnboundInstallProvision = z.infer<typeof unboundInstallProvision>;

export const unboundInstall = z.object({
  vertical: z.string().min(1),
  tenantId,
  scopeId,
  status: scopeStatus,
  /** `fork` is a copy that is neither a preview nor a named environment. */
  kind: z.enum(['production', 'preview', 'environment', 'fork', 'not known']),
  /** The environment's name, where `kind` is `environment`. */
  environment: z.string().min(1).nullable(),
  createdAt: instant,
  /** The script on the install's record; null where there is none. */
  scriptOnRecord: z.string().min(1).nullable(),
  bySlug: unboundInstallBySlug,
  provision: unboundInstallProvision,
  serves: unboundInstallServes,
});
export type UnboundInstall = z.infer<typeof unboundInstall>;

export const unboundInstallsPage = z.object({
  entries: z.array(unboundInstall),
  nextCursor: scopeId.nullable(),
});
export type UnboundInstallsPage = z.infer<typeof unboundInstallsPage>;
