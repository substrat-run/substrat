import { verticalScriptStem, type AppEnvironment, type PlatformActorId, type Scope, type Vertical } from '@substrat-run/contracts';
import type { HostAdmin, ScopeScriptCopy } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { DeployUploadError, stableDeploymentRefFor, type DeleteVerticalScriptFn } from './deploy.js';

/**
 * #5254: the scripts a deleted app leaves that are named after its slug alone — its serving script
 * (`<stem>`) and each earlier major's (`<stem>_m<N>`). Every other script of an app is named with a
 * ULID (a version's archive script, an environment's own), so it cannot be met again; these can. A
 * push of the same slug later finds no serving record, uploads to `<stem>` as a new script, and the
 * runtime refuses it (412, code 10079), because the old script is still there at its own tag.
 *
 * The app's delete therefore deletes them, once the app's registry rows are gone. Deleting a script
 * deletes every Durable Object class it defines, with their storage, and nothing brings that back:
 * the scope objects (a reaped scope's were wiped before the directory recorded it reaped, K-84, or
 * recorded as stranded where the script never implemented the wipe, whose designed end is the
 * script's deletion, #248), and the app's own objects, such as its delivery brokers, with whatever
 * they still hold. A scope's backups live in the backup store, not in the script.
 *
 * The guard reads the whole directory, not the deleted app's rows alone: every registered app, and
 * every tenant's scopes and copy ledger, since a scope bound to another app now can keep its only copy
 * of some data on this script. A read that fails, or that would not fit one request, keeps every script.
 *
 * Reading the old script's tag and uploading over it instead was rejected: any code uploaded to a
 * script reaches every object of its classes by name, so a re-created app would run beside whatever
 * the deleted app left there.
 */

/** The `reason` of a promote refused because a script of the name exists and the platform has no record of it. */
export const UNRECORDED_SERVING_SCRIPT_REASON = 'unrecorded_serving_script';

/** Whether `ref` is a script named after `slug` alone: its serving script or an earlier major's. */
export function isSlugServingScript(slug: string, ref: string): boolean {
  const stem = verticalScriptStem(slug);
  return ref === stableDeploymentRefFor(slug) || (ref.startsWith(`${stem}_m`) && /^\d+$/.test(ref.slice(stem.length + 2)));
}

/** Every script a registered app derives or records: its serving script, its serving record, its earlier majors, its environments'. */
export function registeredAppScripts(
  apps: readonly Pick<Vertical, 'slug' | 'servingRef' | 'earlierMajors'>[],
  environments: readonly Pick<AppEnvironment, 'serving' | 'earlierMajors'>[],
): Set<string> {
  const refs = new Set<string>();
  const add = (ref: string | null | undefined) => {
    if (typeof ref === 'string' && ref) refs.add(ref);
  };
  for (const v of apps) {
    add(stableDeploymentRefFor(v.slug));
    add(v.servingRef);
    for (const m of v.earlierMajors ?? []) add(m.ref);
  }
  for (const e of environments) {
    add(e.serving?.ref);
    for (const m of e.earlierMajors ?? []) add(m.ref);
  }
  return refs;
}

/** What the guard reads, after the app's registry rows are gone. */
export interface DeletedAppScriptHolds {
  readonly slug: string;
  /** {@link registeredAppScripts} of every registered app, and of the deleted app's environments read before the delete. */
  readonly registeredRefs: ReadonlySet<string>;
  /** Every scope the directory records, in every tenant and status. */
  readonly scopes: readonly Pick<Scope, 'id' | 'tenantId' | 'status' | 'servingRef' | 'vertical'>[];
  /** Every copy-ledger entry, of any scope and in any state, that names one of the scripts judged. */
  readonly copies: readonly Pick<ScopeScriptCopy, 'tenantId' | 'scopeId' | 'scriptRef' | 'state'>[];
}

/**
 * Whether a deleted app's script may be deleted, and the one place that decides it. Null when it may go;
 * otherwise the reason it stays.
 *
 * - **It is named after the slug alone** ({@link isSlugServingScript}); nothing else is this guard's.
 * - **No registered app derives or records it** ({@link registeredAppScripts}): the slug registered
 *   again, any other app's serving record, earlier majors or environments.
 * - **No scope of the slug is in any status but `reaped`.** The app's delete refused that already; read again here.
 * - **No scope in any status but `reaped` is served from it**, whatever app it is bound to.
 * - **No copy-ledger entry but a `done` one names it**, whatever app its scope is bound to: a pending,
 *   eligible, retained or kept copy is data a move, a sweep or a person may still need.
 * - **No `done` entry names it for a scope that is not reaped**, or for one the directory no longer lists.
 */
export function deletedAppScriptDeleteRefusal(input: DeletedAppScriptHolds & { readonly ref: string }): string | null {
  const { slug, ref } = input;
  const kept = `the script '${ref}' of the deleted app '${slug}' is kept`;
  if (!isSlugServingScript(slug, ref)) return `${kept}: it is not a script named after the slug alone`;
  if (input.registeredRefs.has(ref)) return `${kept}: a registered app derives or records it`;
  const own = input.scopes.find((s) => s.vertical === slug && s.status !== 'reaped');
  if (own) return `${kept}: the scope ${own.id} is ${own.status}`;
  const served = input.scopes.find((s) => s.servingRef === ref && s.status !== 'reaped');
  if (served) return `${kept}: the scope ${served.id} (${served.status}) is served from it`;
  const copy = input.copies.find((c) => c.scriptRef === ref && c.state !== 'done');
  if (copy) return `${kept}: a ${copy.state} copy of the scope ${copy.scopeId} is on it`;
  const status = new Map(input.scopes.map((s) => [`${s.tenantId}/${s.id}`, s.status]));
  const live = input.copies.find((c) => c.scriptRef === ref && status.get(`${c.tenantId}/${c.scopeId}`) !== 'reaped');
  if (live) return `${kept}: the scope ${live.scopeId} has a copy on it and is ${status.get(`${live.tenantId}/${live.scopeId}`) ?? 'not listed'}`;
  return null;
}

/** What the app's delete read before it deleted the rows, which the scripts are judged by after. */
export interface DeletedAppBefore {
  readonly vertical: Pick<Vertical, 'slug' | 'servingRef' | 'earlierMajors'>;
  readonly environments: readonly Pick<AppEnvironment, 'serving' | 'earlierMajors'>[];
}

/** Read what {@link deleteDeletedAppScripts} needs of the app, before its rows are deleted. A failed read fails the app's delete. */
export async function deletedAppBefore(admin: HostAdmin, actor: PlatformActorId, vertical: Vertical): Promise<DeletedAppBefore> {
  const environments = vertical.ownerTenant ? await admin.listEnvironments(actor, vertical.ownerTenant, vertical.slug) : [];
  return { vertical, environments };
}

/**
 * The most directory reads one delete spends on the guard: one per registered app with an owner (its
 * environments) and two per tenant (its scopes, its copy ledger). Past it every script is kept, and the
 * delete says so: the request shares its subrequests with everything else the delete does.
 */
export const DELETED_APP_GUARD_READS = 400;
/** One tenant's copy ledger is read in one page of this many entries; a full page keeps every script. */
export const DELETED_APP_COPY_PAGE = 5000;

/** What the app's delete did with its scripts. */
export interface DeletedAppScripts {
  readonly deleted: string[];
  readonly kept: { ref: string; reason: string }[];
}

/**
 * Delete the scripts a deleted app's slug names ({@link isSlugServingScript}), each past
 * {@link deletedAppScriptDeleteRefusal}, whose holds are read here, after the rows are gone. A script the
 * namespace does not hold answers `deleted: false` and is not listed. A delete that fails is kept, with
 * its error: the app is deleted whatever happens to its scripts.
 */
export async function deleteDeletedAppScripts(
  deps: { readonly admin: HostAdmin; readonly actor: PlatformActorId; readonly deleteScript: DeleteVerticalScriptFn },
  before: DeletedAppBefore,
): Promise<DeletedAppScripts> {
  const { admin, actor } = deps;
  const slug = before.vertical.slug;
  const refs = [...new Set([
    stableDeploymentRefFor(slug),
    before.vertical.servingRef,
    ...(before.vertical.earlierMajors ?? []).map((m) => m.ref),
  ].filter((r): r is string => typeof r === 'string' && isSlugServingScript(slug, r)))];
  const out: DeletedAppScripts = { deleted: [], kept: [] };
  const keepAll = (reason: string): DeletedAppScripts => ({ deleted: [], kept: refs.map((ref) => ({ ref, reason })) });
  let holds: DeletedAppScriptHolds;
  try {
    const apps = await admin.listVerticals(actor);
    const tenants = await admin.listTenants(actor);
    const owned = apps.filter((v) => v.ownerTenant);
    const reads = owned.length + 2 * tenants.length;
    if (reads > DELETED_APP_GUARD_READS) {
      return keepAll(`the guard would read the directory ${reads} times, more than the ${DELETED_APP_GUARD_READS} one delete may`);
    }
    const environments = [...before.environments];
    for (const v of owned) environments.push(...await admin.listEnvironments(actor, v.ownerTenant!, v.slug));
    const scopes: Scope[] = [];
    const copies: ScopeScriptCopy[] = [];
    const judged = new Set(refs);
    for (const t of tenants) {
      scopes.push(...await admin.listScopes(actor, { tenantId: t.id }));
      const page = await admin.listScopeScriptCopies(actor, { tenantId: t.id, limit: DELETED_APP_COPY_PAGE });
      if (page.length >= DELETED_APP_COPY_PAGE) throw new Error(`the copy ledger of tenant ${t.id} fills a page of ${DELETED_APP_COPY_PAGE}`);
      copies.push(...page.filter((c) => judged.has(c.scriptRef)));
    }
    holds = { slug, registeredRefs: registeredAppScripts(apps, environments), scopes, copies };
  } catch (err) {
    return keepAll(`its holds could not be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const ref of refs) {
    const reason = deletedAppScriptDeleteRefusal({ ...holds, ref });
    if (reason !== null) {
      out.kept.push({ ref, reason });
      continue;
    }
    try {
      // The registry again, immediately before the delete: the walk above takes many reads, and a push
      // and first promote of a slug can land during it. A promote needs its app registered first, so an
      // app this read does not find cannot have created the script before the delete below.
      // An environment's script carries `_e`, so it is never one of the names judged here.
      if (registeredAppScripts(await admin.listVerticals(actor), []).has(ref)) {
        out.kept.push({ ref, reason: `the script '${ref}' of the deleted app '${slug}' is kept: a registered app derives or records it` });
        continue;
      }
    } catch (err) {
      out.kept.push({ ref, reason: `the registry could not be read again before the delete: ${err instanceof Error ? err.message : String(err)}` });
      continue;
    }
    try {
      if ((await deps.deleteScript(ref)).deleted) out.deleted.push(ref);
    } catch (err) {
      out.kept.push({ ref, reason: `the delete failed: ${err instanceof Error ? err.message : String(err)}` });
    }
  }
  return out;
}

/** Whether an upload failed because the runtime holds the script at another migration tag (412, code 10079). */
export function isMigrationTagRefusal(e: unknown): boolean {
  return e instanceof DeployUploadError && e.upstreamStatus === 412 && /\b10079\b|migration tag precondition/i.test(e.message);
}

/**
 * A serve onto a script the directory has no serving record of, refused by the runtime because a script
 * of that name exists already (#5254). Nothing was uploaded, and nothing here touches that script.
 */
export class UnrecordedServingScript extends ControlPlaneError {
  constructor(readonly slug: string, readonly ref: string) {
    super(
      409,
      `promoted, but not running: a script named '${ref}' already exists and the platform has no record of it, ` +
        `so '${slug}' cannot be served there. Nothing was uploaded, and that script was not changed. ` +
        'The platform team has to look at it before this app can be served',
    );
    this.name = 'UnrecordedServingScript';
  }
}
