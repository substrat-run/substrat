import { verticalScriptStem, type AppEnvironment, type PlatformActorId, type Vertical } from '@substrat-run/contracts';
import { SIGN_IN_RECORDS_MOVE_ID, isLiveCopyState, type HostAdmin, type ScopeScriptCopy, type ScriptHoldScope } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { DeployUploadError, stableDeploymentRefFor, type DeleteVerticalScriptFn } from './deploy.js';
import { unrecordedMovesRefusal } from './moved-from-scripts.js';
import { uncarriedClassesOf } from './uncarried-state.js';
import { settleRecordsGoneWithScript } from './scope-copy-cleanup.js';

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
 * every scope, copy-ledger entry and environment in any tenant that names the scripts, since a scope
 * bound to another app now can keep its only copy of some data on this script. That second half is one
 * read by script name (`HostAdmin.scriptHolds`, #5265), not a walk of every tenant, so it costs the same
 * whatever the number of tenants. A read that fails, or that would not fit one page, keeps every script.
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
  /**
   * {@link registeredAppScripts} of every registered app and of the deleted app's environments read before
   * the delete, and each judged script any environment in the directory serves from or records.
   */
  readonly registeredRefs: ReadonlySet<string>;
  /**
   * The scopes the directory records that bear on the scripts judged: every one of the slug or served from
   * one of them (a reaped one may be left out), and every one, in any status, a copy below names.
   */
  readonly scopes: readonly ScriptHoldScope[];
  /** Every copy-ledger entry, of any scope and in any state, that names one of the scripts judged. */
  readonly copies: readonly Pick<ScopeScriptCopy, 'tenantId' | 'scopeId' | 'scriptRef' | 'moveId' | 'state'>[];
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
 *
 * Every rule about a scope moved away reads the copy ledger, so {@link deletedAppBefore} keeps the scripts of an
 * app older than what the ledger covers, unless their versions define no class but the scope's own store.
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
  // A stranded entry (#5537) is no live copy: deleting the script is how it ends.
  // Sign-in records a reaped scope left there end with the script too: deleting it is how they go.
  const holding = input.copies.filter((c) => c.scriptRef === ref && c.moveId !== SIGN_IN_RECORDS_MOVE_ID);
  const copy = holding.find((c) => isLiveCopyState(c.state));
  if (copy) return `${kept}: a ${copy.state} copy of the scope ${copy.scopeId} is on it`;
  const status = new Map(input.scopes.map((s) => [`${s.tenantId}/${s.id}`, s.status]));
  const live = holding.find((c) => status.get(`${c.tenantId}/${c.scopeId}`) !== 'reaped');
  if (live) return `${kept}: the scope ${live.scopeId} has a copy on it and is ${status.get(`${live.tenantId}/${live.scopeId}`) ?? 'not listed'}`;
  return null;
}

/** What the app's delete read before it deleted the rows, which the scripts are judged by after. */
export interface DeletedAppBefore {
  readonly vertical: Pick<Vertical, 'slug' | 'servingRef' | 'earlierMajors'>;
  readonly environments: readonly Pick<AppEnvironment, 'serving' | 'earlierMajors'>[];
  /** Why its scripts stay whatever the directory holds of them, or null (`unrecordedMovesRefusal`). */
  readonly unrecordedMoves: string | null;
}

/** Read what {@link deleteDeletedAppScripts} needs of the app, before its rows are deleted. A failed read fails the app's delete. */
export async function deletedAppBefore(admin: HostAdmin, actor: PlatformActorId, vertical: Vertical): Promise<DeletedAppBefore> {
  const environments = vertical.ownerTenant ? await admin.listEnvironments(actor, vertical.ownerTenant, vertical.slug) : [];
  // An app older than what the ledger covers keeps its scripts, unless every version they serve defines no
  // class but the scope's own store.
  let unrecordedMoves = unrecordedMovesRefusal(vertical.createdAt);
  if (unrecordedMoves && vertical.servingVersionId) {
    let stateless = true;
    for (const id of [vertical.servingVersionId, ...(vertical.earlierMajors ?? []).map((m) => m.versionId)]) {
      stateless &&= uncarriedClassesOf(await admin.versionManifest(actor, vertical.slug, id))?.length === 0;
    }
    if (stateless) unrecordedMoves = null;
  }
  return { vertical, environments, unrecordedMoves };
}

/**
 * Each statement of the guard's read by script name answers at most this many rows; a full page keeps
 * every script. The read is a fixed number of index lookups, whatever the number of tenants (#5265).
 */
export const DELETED_APP_COPY_PAGE = 5000;

/** What the app's delete did with its scripts. */
export interface DeletedAppScripts {
  readonly deleted: string[];
  readonly kept: { ref: string; reason: string }[];
}

/** The scripts the delete of an app reaches: those its slug names. */
export function deletedAppScriptRefs({ vertical }: DeletedAppBefore): string[] {
  return [...new Set([
    stableDeploymentRefFor(vertical.slug),
    vertical.servingRef,
    ...(vertical.earlierMajors ?? []).map((m) => m.ref),
  ].filter((r): r is string => typeof r === 'string' && isSlugServingScript(vertical.slug, r)))];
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
  const refs = deletedAppScriptRefs(before);
  const out: DeletedAppScripts = { deleted: [], kept: [] };
  if (refs.length === 0) return out;
  const keepAll = (reason: string): DeletedAppScripts => ({ deleted: [], kept: refs.map((ref) => ({ ref, reason })) });
  // Every registered app (one read), and what the directory holds of these names in any tenant (one read
  // by name). Asked again immediately before each delete: a push and first promote of the slug, a move of
  // some scope's data onto the script or an environment's record of it can land in between.
  // The registry is read last: a promote needs its app registered first, so a script a promote created before
  // the delete is in that read, even when it landed while the holds were being read.
  const read = async (): Promise<DeletedAppScriptHolds> => {
    const held = await admin.scriptHolds(actor, { refs, vertical: slug, limit: DELETED_APP_COPY_PAGE });
    const apps = await admin.listVerticals(actor);
    const registeredRefs = registeredAppScripts(apps, before.environments);
    for (const ref of held.environmentRefs) registeredRefs.add(ref);
    return { slug, registeredRefs, scopes: held.scopes, copies: held.copies };
  };
  if (before.unrecordedMoves) return keepAll(before.unrecordedMoves);
  let holds: DeletedAppScriptHolds;
  try {
    holds = await read();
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
      const again = deletedAppScriptDeleteRefusal({ ...(await read()), ref });
      if (again !== null) {
        out.kept.push({ ref, reason: again });
        continue;
      }
    } catch (err) {
      out.kept.push({ ref, reason: `its holds could not be read again before the delete: ${err instanceof Error ? err.message : String(err)}` });
      continue;
    }
    try {
      const answer = await deps.deleteScript(ref);
      if (answer.deleted) out.deleted.push(ref);
      await settleRecordsGoneWithScript(admin, actor, slug, ref, answer);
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
