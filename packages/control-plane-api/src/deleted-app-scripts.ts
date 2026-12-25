import { verticalScriptStem, type AppEnvironment, type PlatformActorId, type Scope, type Vertical } from '@substrat-run/contracts';
import type { HostAdmin, ScopeScriptCopy } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { heldCopies } from './archive-script-retention.js';
import { DeployUploadError, stableDeploymentRefFor, type DeleteVerticalScriptFn } from './deploy.js';

/**
 * #5254: the scripts a deleted app leaves that are named after its slug alone — its serving script
 * (`<stem>`) and each earlier major's (`<stem>_m<N>`). Every other script of an app is named with a
 * ULID (a version's archive script, an environment's own), so it cannot be met again; these can. A
 * push of the same slug later finds no serving record, uploads to `<stem>` as a new script, and the
 * runtime refuses it (412, code 10079), because the old script is still there at its own tag.
 *
 * The app's delete therefore deletes them, once the app's registry rows are gone. Deleting a script
 * deletes every Durable Object class it defines, with their storage, and nothing brings that back; the
 * delete of the app already refused while any scope of it was not `reaped`, and a reaped scope's
 * storage was wiped before the directory recorded it reaped (K-84), or recorded as stranded where the
 * script never implemented the wipe — bytes no platform verb can reach, which the script's deletion is
 * the designed end of (#248). A scope's backups live in the backup store, not in the script, and a
 * restore lands in a new scope wherever its app serves then.
 *
 * Reading the old script's tag and uploading over it instead was rejected: any code uploaded to a
 * script reaches every object of its classes by name, so a re-created app would run beside whatever
 * the deleted app's scopes left there.
 */

/** The `reason` of a promote refused because the namespace holds a script an earlier app of the slug left. */
export const STALE_SERVING_SCRIPT_REASON = 'stale_serving_script';

/** Whether `ref` is a script named after `slug` alone: its serving script or an earlier major's. */
export function isSlugServingScript(slug: string, ref: string): boolean {
  const stem = verticalScriptStem(slug);
  return ref === stableDeploymentRefFor(slug) || (ref.startsWith(`${stem}_m`) && /^\d+$/.test(ref.slice(stem.length + 2)));
}

/** What the guard reads, after the app's registry rows are gone. */
export interface DeletedAppScriptHolds {
  readonly slug: string;
  /** Whether a vertical of this slug is registered now: a push that landed after the delete. */
  readonly registered: boolean;
  /** Every scope the directory records for the slug, in every status. */
  readonly scopes: readonly Pick<Scope, 'id' | 'tenantId' | 'status' | 'servingRef'>[];
  /** Every copy-ledger entry of those scopes that is not `done`. */
  readonly copies: readonly Pick<ScopeScriptCopy, 'scopeId' | 'scriptRef' | 'state'>[];
  /** The owner tenant's named environments of the app, read before the delete. */
  readonly environments: readonly Pick<AppEnvironment, 'serving' | 'earlierMajors'>[];
}

/**
 * Whether a deleted app's script may be deleted, and the one place that decides it. Null when it may go;
 * otherwise the reason it stays.
 *
 * - **It is named after the slug alone** ({@link isSlugServingScript}); nothing else is this guard's.
 * - **The slug is not registered again.** A push after the delete may already serve from it.
 * - **No scope of the slug is in any status but `reaped`.** The app's delete refused that already; read again here.
 * - **No copy is left on it.** No copy-ledger entry in any state but `done` names it: a kept or
 *   retained copy is data a person may still resolve.
 * - **No named environment of the app names it.**
 */
export function deletedAppScriptDeleteRefusal(input: DeletedAppScriptHolds & { readonly ref: string }): string | null {
  const { slug, ref } = input;
  const kept = `the script '${ref}' of the deleted app '${slug}' is kept`;
  if (!isSlugServingScript(slug, ref)) return `${kept}: it is not a script named after the slug alone`;
  if (input.registered) return `${kept}: the slug was registered again`;
  const scope = input.scopes.find((s) => s.status !== 'reaped');
  if (scope) return `${kept}: the scope ${scope.id} is ${scope.status}`;
  const copy = input.copies.find((c) => c.scriptRef === ref && c.state !== 'done');
  if (copy) return `${kept}: a ${copy.state} copy of the scope ${copy.scopeId} is on it`;
  if (input.environments.some((e) => e.serving?.ref === ref || (e.earlierMajors ?? []).some((m) => m.ref === ref))) {
    return `${kept}: a named environment of the app names it`;
  }
  return null;
}

/** What the app's delete read before it deleted the rows, which the scripts are judged by after. */
export interface DeletedAppBefore {
  readonly vertical: Pick<Vertical, 'slug' | 'servingRef' | 'earlierMajors'>;
  readonly environments: readonly Pick<AppEnvironment, 'serving' | 'earlierMajors'>[];
}

/** Read what {@link deleteDeletedAppScripts} needs of the app, before its rows are deleted. */
export async function deletedAppBefore(admin: HostAdmin, actor: PlatformActorId, vertical: Vertical): Promise<DeletedAppBefore> {
  const environments = vertical.ownerTenant ? await admin.listEnvironments(actor, vertical.ownerTenant, vertical.slug) : [];
  return { vertical, environments };
}

/** The most scopes whose copy ledger one delete reads; past it, the scripts are kept and the delete says so. */
export const DELETED_APP_SCOPES_READ = 200;

/** What the app's delete did with its scripts. */
export interface DeletedAppScripts {
  readonly deleted: string[];
  readonly kept: { ref: string; reason: string }[];
}

/**
 * Delete the scripts a deleted app's slug names ({@link isSlugServingScript}), each past
 * {@link deletedAppScriptDeleteRefusal}, whose holds are read here, after the rows are gone. A script the
 * namespace does not hold answers `deleted: false` and is not listed. A delete that fails is kept, with
 * its error: the app is deleted whatever happens to its scripts, and a later push says what is left.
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
    const scopes = await admin.listScopes(actor, { vertical: slug });
    if (scopes.length > DELETED_APP_SCOPES_READ) {
      return keepAll(`the app had ${scopes.length} scopes, more than the ${DELETED_APP_SCOPES_READ} one delete reads the copies of`);
    }
    holds = {
      slug,
      registered: (await admin.listVerticals(actor)).some((v) => v.slug === slug),
      scopes,
      copies: await heldCopies(admin, actor, scopes),
      environments: before.environments,
    };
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
 * A serve onto a script the directory has no record of, refused by the runtime because the script is
 * there already (#5254): left by an earlier app of the same slug, deleted before its delete removed it.
 * Nothing was uploaded, and nothing here touches the old script: it can hold that app's data.
 */
export class StaleServingScript extends ControlPlaneError {
  constructor(readonly slug: string, readonly ref: string) {
    super(
      409,
      `promoted, but not running: an earlier app named '${slug}' was deleted and its script '${ref}' is still in place, ` +
        'so this app cannot be served under that name. Nothing was uploaded, and the earlier app\'s data was not touched. ' +
        `Delete this app and push it again (a delete now also removes that script), or ask the platform team to remove it`,
    );
    this.name = 'StaleServingScript';
  }
}

