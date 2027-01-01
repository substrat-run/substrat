import {
  SCOPE_STORE_SCRIPT_PREFIX,
  STORE_DRIVER_ID,
  scopeStoreScriptName,
  type AppEnvironment,
  type PlatformActorId,
  type Scope,
  type ScopeBackup,
  type StoreDriverRegistration,
  type Vertical,
} from '@substrat-run/contracts';
import { STORE_SCRIPT_QUIET_DAYS, storeAppHoldKey, ulid, type HostAdmin, type StoreScriptQuietRecord } from '@substrat-run/kernel';
import type { ScopeBackupStore } from './backups.js';
import type { DeleteVerticalScriptFn } from './deploy.js';
import { STORE_OBJECT_CLASS } from './store-entry.generated.js';
import { classesHeldRefusal, scriptClassesHeld, type ReadScriptBindingsFn } from './uncarried-state.js';

/**
 * The store-script retention (D-70, option 1). A store script is one per (driver, app), and nothing
 * deleted one: neither a tenant's deletion nor an uninstall reaches it, so the store scripts of an app
 * nobody runs any more stayed for good, and with them the entry that imports the driver, which
 * D-67's lift has to answer for. This deletes a store script once its app has nothing left that could
 * need it, so that a later push of the app builds a new one (supervised, once D-70's switch is on).
 *
 * Deleting a script deletes every object it defines with its storage and its point-in-time history,
 * and nothing brings that back. So a script goes only when every condition below holds, and the one
 * place that decides it is {@link storeScriptDeleteRefusal}.
 *
 * The owner's decision (2026-12-24): existing stores stay where they are (option 1 of
 * `docs/architecture/store-existing-data.md`), and a store script whose app has no install left is
 * deleted. Off unless the control plane's `STORE_SCRIPT_RETENTION` says `report` or `delete`.
 */
export const STORE_SCRIPT_RETENTION_SETTING = 'STORE_SCRIPT_RETENTION';
export type StoreScriptRetentionMode = 'report' | 'delete';

/** `report` or `delete`; anything else, unset included, is off. */
export function storeScriptRetentionMode(setting: unknown): StoreScriptRetentionMode | null {
  return setting === 'report' || setting === 'delete' ? setting : null;
}

/** How many store scripts one scheduled pass judges at most. */
export const STORE_SCRIPT_RETENTION_PER_PASS = 5;
/** How long a pass holds a driver exclusively while it judges and deletes one of its scripts. */
export const STORE_SCRIPT_RETENTION_HOLD_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

/**
 * The (driver, app) a store script name belongs to, or null when it is not one an app's store is
 * uploaded as: the canary scripts (`substrat-store-<driver>--canary`, `…--canary-loaded`), a driver
 * this control plane does not register, and any name {@link scopeStoreScriptName} would not mint
 * for what it parses to.
 */
export function storeScriptOwner(
  scriptName: string,
  drivers: readonly Pick<StoreDriverRegistration, 'driver'>[],
): { driver: string; vertical: string } | null {
  if (!scriptName.startsWith(SCOPE_STORE_SCRIPT_PREFIX)) return null;
  const rest = scriptName.slice(SCOPE_STORE_SCRIPT_PREFIX.length);
  const cut = rest.indexOf('-');
  if (cut <= 0) return null;
  const driver = rest.slice(0, cut);
  const encoded = rest.slice(cut + 1);
  if (!STORE_DRIVER_ID.test(driver) || !drivers.some((d) => d.driver === driver)) return null;
  const vertical = encoded.replace('_', '/');
  try {
    return scopeStoreScriptName(vertical, driver) === scriptName ? { driver, vertical } : null;
  } catch {
    return null;
  }
}

/** What the guard reads of one app, under the driver's and the app's exclusive holds. */
export interface StoreScriptHolds {
  /** The app's record; null when the directory holds none (a deleted app). */
  readonly vertical: Pick<Vertical, 'servingRef' | 'servingVersionId' | 'earlierMajors'> | null;
  /** Every scope of the app the directory still names, in every tenant and status. */
  readonly scopes: readonly Pick<Scope, 'id' | 'tenantId' | 'status'>[];
  /** The owner tenant's environments of the app, as listed: production first (no row of its own), then each named one. */
  readonly environments: readonly Pick<AppEnvironment, 'name' | 'production'>[];
  /**
   * The backups of those scopes; null when this control plane has no backup store to read them from.
   * Only the backups of scopes the directory still names: a backup is listed by its scope, and a scope
   * whose row is gone (a preview deleted outright, a tenant removed) is not reached. See
   * {@link storeScriptHoldsOf} for what that means for a restore of one.
   */
  readonly backups: readonly Pick<ScopeBackup, 'scopeId' | 'capturedAt' | 'expiresAt'>[] | null;
}

/**
 * What holds the script, before the quiet window is looked at; null when nothing does. Each is a
 * way the store's objects may still hold data somebody can reach:
 *
 * - **Production serves the app**, or an earlier major does. A served app can be installed at any
 *   moment, and an install's store data lands in this script.
 * - **A scope of the app is not reaped**: an install, a preview, a fork, a child scope, one being
 *   provisioned or restored into, archived, suspended or being deleted. Its store data is in this
 *   script's objects.
 * - **A named environment of the app exists.** It serves previews whose stores are here.
 * - **The backups cannot be read**, because this control plane has no backup store: unknown holds.
 * - **A backup of a scope the directory names can still be restored**: it has no end, or its end
 *   (K-79, K-84) has not passed. A restore lands its store pages in this script.
 */
export function storeScriptHold(holds: StoreScriptHolds, now: number): string | null {
  const v = holds.vertical;
  if (v?.servingRef || v?.servingVersionId) return 'production serves the app';
  if ((v?.earlierMajors ?? []).length > 0) return 'an earlier major of the app is served';
  const scope = holds.scopes.find((s) => s.status !== 'reaped');
  if (scope) return `the scope ${scope.id} of tenant ${scope.tenantId} is ${scope.status}`;
  const env = holds.environments.find((e) => !e.production);
  if (env) return `the named environment '${env.name}' of the app exists`;
  if (holds.backups === null) return 'no backup store is configured, so its backups cannot be read';
  const backup = holds.backups.find((b) => !b.expiresAt || Date.parse(b.expiresAt) > now);
  if (backup) {
    return `the backup of the scope ${backup.scopeId} taken at ${backup.capturedAt} can still be restored ` +
      (backup.expiresAt ? `(until ${backup.expiresAt})` : '(it has no end)');
  }
  return null;
}

/**
 * Whether a store script may be deleted, and the one place that decides it. Null when it may go;
 * otherwise the reason it stays. On top of {@link storeScriptHold}:
 *
 * - **It is an app's store script**, of a driver this control plane registers ({@link storeScriptOwner}),
 *   never a canary.
 * - **Nothing has held it for {@link STORE_SCRIPT_QUIET_DAYS} days.** A pass that finds nothing holding a
 *   script records when (`quiet`). Every push and serve of the app clears that record under the
 *   driver's shared hold; every write that creates or ends a scope of the app (a provision, an import,
 *   a fork, a restore, a preview's delete, a reap) clears it under the app's shared hold
 *   (`withStoreAppHold` in the kernel); and so does a pass that finds a hold. So the window counts from
 *   after the last scope came or went, even one that came and went between two passes. It is the time
 *   a deleted app's backups are kept (K-84) and a Durable Object's point-in-time recovery reaches back.
 */
export function storeScriptDeleteRefusal(input: {
  readonly scriptName: string;
  readonly drivers: readonly Pick<StoreDriverRegistration, 'driver'>[];
  readonly holds: StoreScriptHolds;
  readonly quiet: Pick<StoreScriptQuietRecord, 'quietSince'> | null;
  readonly now: number;
  readonly quietDays?: number;
}): string | null {
  const kept = `the store script '${input.scriptName}' is kept`;
  if (!storeScriptOwner(input.scriptName, input.drivers)) return `${kept}: it is not the store script of an app for a registered driver`;
  const hold = storeScriptHold(input.holds, input.now);
  if (hold) return `${kept}: ${hold}`;
  const days = input.quietDays ?? STORE_SCRIPT_QUIET_DAYS;
  if (!input.quiet) return `${kept}: no pass has yet found it with nothing holding it`;
  if (input.now - Date.parse(input.quiet.quietSince) < days * DAY_MS) {
    return `${kept}: nothing has held it only since ${input.quiet.quietSince}, less than ${days} days`;
  }
  return null;
}

/**
 * Everything the guard reads of one app: its record, its scopes, its environments and their backups.
 *
 * **It trusts the directory to name every scope of the app.** On Cloudflare, `listScopes({ vertical })`
 * across tenants is answered by the directory's copy of the scope rows, with the per-tenant install
 * index read in shadow only (`fromInstallIndex`, K-68): an install the copy lacks would read as no
 * install. The copy holds every row today; the K-68 step that stops writing it must move this reader
 * to the index (or the tenants' own objects) first, and `app-install-index.test.ts` pins the copy's
 * answer for it.
 *
 * **Backups are read only for the scopes the directory still names.** A backup of a scope whose row is
 * gone, or one taken before K-84 gave a deleted scope's backups an end, is not listed here and holds
 * nothing. Its bytes are not in the store script (a backup is a copy of the scope's pages, kept in the
 * backup store), so deleting the script loses none of them: a restore of such a backup provisions a
 * scope first, which takes the app's store hold and restarts the window, and its store pages land once
 * a push or serve of the app has created the script again (the store ensurer creates a missing one).
 */
export async function storeScriptHoldsOf(
  admin: HostAdmin,
  actor: PlatformActorId,
  vertical: string,
  backups: Pick<ScopeBackupStore, 'list'> | undefined,
): Promise<StoreScriptHolds> {
  const record = (await admin.listVerticals(actor)).find((v) => v.slug === vertical) ?? null;
  // Settled, as every read of one app's installs is by default: an empty answer here deletes the store script.
  const scopes = await admin.listScopes(actor, { vertical });
  const environments = record?.ownerTenant ? await admin.listEnvironments(actor, record.ownerTenant, vertical) : [];
  let held: ScopeBackup[] | null = null;
  if (backups) {
    held = [];
    for (const scope of scopes) held.push(...(await backups.list({ tenantId: scope.tenantId, scopeId: scope.id })));
  }
  return { vertical: record, scopes, environments, backups: held };
}

/** What one pass of the retention found, script by script. */
export interface StoreScriptPass {
  readonly mode: StoreScriptRetentionMode;
  /** The app store scripts the namespace holds (canaries and other scripts not counted). */
  scripts: number;
  /** The scripts this pass judged. */
  readonly judged: string[];
  /** Kept, and why: something holds it, or its quiet window has not passed. */
  readonly kept: { script: string; reason: string }[];
  /** Nothing holds it now, with the date the quiet window runs from (null in `report` before any `delete` pass). */
  readonly quiet: { script: string; since: string | null }[];
  /** The scripts the guard let go. In `report` mode none of them is deleted. */
  readonly candidates: string[];
  /** Deleted, in `delete` mode. */
  readonly deleted: string[];
  /** A script whose driver or app another holder held (a push, serve, rollout or rebuild; a scope of the app coming or going); judged on a later pass. */
  readonly busy: string[];
  /** A script whose judgement or delete failed; nothing of it was deleted unless it is also in `deleted`. */
  readonly failed: { script: string; error: string }[];
}

/**
 * One scheduled pass of the retention: at most `perPass` of the app store scripts the dispatch
 * namespace holds, in an order that turns with `rotation`.
 *
 * In `report` mode it only reads: no hold, no quiet record, no delete. It says what holds each
 * script, and which would go once a `delete` pass had found it quiet for the window.
 *
 * In both modes a script the guard would let go has its own bindings read, one read a script: one that holds any
 * class but the platform's store object, or cannot be read, is kept ({@link classesHeldRefusal}).
 *
 * In `delete` mode, per script: the driver and the app are held exclusively (a push, serve, rollout or
 * rebuild in progress, or a scope of the app coming or going, makes it `busy`), and under those holds
 * the app's holds are read, the quiet record cleared if
 * something holds it, written if nothing does and none is there, and the script deleted only when
 * {@link storeScriptDeleteRefusal} lets it go. The delete comes first and its record after, so the
 * record never names a script still there; a record that fails after a delete is left for the next
 * pass, which no longer lists the script.
 */
export async function pruneStoreScripts(
  deps: {
    readonly admin: HostAdmin;
    readonly actor: PlatformActorId;
    readonly drivers: readonly Pick<StoreDriverRegistration, 'driver'>[];
    /** Every script name the dispatch namespace holds. */
    readonly listScripts: () => Promise<readonly string[]>;
    readonly deleteScript: DeleteVerticalScriptFn;
    readonly readBindings: ReadScriptBindingsFn;
    readonly backups: Pick<ScopeBackupStore, 'list'> | undefined;
    readonly now: number;
  },
  opts: { readonly mode: StoreScriptRetentionMode; readonly rotation: number; readonly perPass?: number; readonly quietDays?: number },
): Promise<StoreScriptPass> {
  const { admin, actor } = deps;
  const pass: StoreScriptPass = { mode: opts.mode, scripts: 0, judged: [], kept: [], quiet: [], candidates: [], deleted: [], busy: [], failed: [] };
  const owned = [...new Set(await deps.listScripts())]
    .map((script) => ({ script, owner: storeScriptOwner(script, deps.drivers) }))
    .filter((s): s is { script: string; owner: { driver: string; vertical: string } } => s.owner !== null)
    .sort((a, b) => (a.script < b.script ? -1 : 1));
  pass.scripts = owned.length;
  if (!owned.length) return pass;
  const perPass = opts.perPass ?? STORE_SCRIPT_RETENTION_PER_PASS;
  const n = owned.length;
  const start = (((opts.rotation * perPass) % n) + n) % n;
  for (let i = 0; i < Math.min(perPass, n); i++) {
    const { script, owner } = owned[(start + i) % n]!;
    pass.judged.push(script);
    const holder = ulid();
    // Two exclusive holds, one holder: the driver's, so no push, serve or rollout writes the script
    // meanwhile, and the app's (`storeAppHoldKey`), so no scope of the app comes or goes between the
    // judgement and the delete. A provision, import, fork, restore, preview delete or reap takes the
    // app's hold shared and clears the quiet record, so the window restarts whatever the pass cadence.
    const keys = [owner.driver, storeAppHoldKey(owner.vertical)];
    const held: string[] = [];
    try {
      if (opts.mode === 'delete') {
        for (const driver of keys) {
          if (!(await admin.holdStoreDriver(actor, { driver, holder, mode: 'exclusive', ttlMs: STORE_SCRIPT_RETENTION_HOLD_MS }))) break;
          held.push(driver);
        }
        if (held.length < keys.length) {
          pass.busy.push(script);
          continue;
        }
      }
      const holds = await storeScriptHoldsOf(admin, actor, owner.vertical, deps.backups);
      let quiet = await admin.storeScriptQuiet(actor, { scriptName: script });
      const hold = storeScriptHold(holds, deps.now);
      if (hold) {
        if (opts.mode === 'delete' && quiet) await admin.clearStoreScriptQuiet(actor, { scriptName: script });
        pass.kept.push({ script, reason: hold });
        continue;
      }
      if (opts.mode === 'delete' && !quiet) quiet = await admin.noteStoreScriptQuiet(actor, { scriptName: script, ...owner });
      pass.quiet.push({ script, since: quiet?.quietSince ?? null });
      const refusal = storeScriptDeleteRefusal({
        scriptName: script, drivers: deps.drivers, holds, quiet, now: deps.now,
        ...(opts.quietDays !== undefined ? { quietDays: opts.quietDays } : {}),
      });
      if (refusal !== null) {
        pass.kept.push({ script, reason: refusal });
        continue;
      }
      // The store object's data is what the holds above answer for. Nothing answers for another class.
      const classes = await deps.readBindings(script).then((bindings) => scriptClassesHeld(script, bindings, { mustBind: STORE_OBJECT_CLASS }), () => null);
      const other = classesHeldRefusal(classes, { ref: null, classes: [STORE_OBJECT_CLASS] });
      if (other !== null) {
        pass.kept.push({ script, reason: `the store script '${script}' is kept: ${other}` });
        continue;
      }
      pass.candidates.push(script);
      if (opts.mode !== 'delete') continue;
      // The holds must still be ours: a pass that outlived one judged what another holder may have changed.
      let renewed = true;
      for (const driver of keys) {
        renewed = renewed && (await admin.holdStoreDriver(actor, { driver, holder, mode: 'exclusive', ttlMs: STORE_SCRIPT_RETENTION_HOLD_MS, renew: true }));
      }
      if (!renewed) {
        pass.busy.push(script);
        continue;
      }
      await deps.deleteScript(script);
      pass.deleted.push(script);
      await admin.recordStoreScriptDeleted(actor, { scriptName: script, ...owner, quietSince: quiet!.quietSince });
    } catch (err) {
      pass.failed.push({ script, error: err instanceof Error ? err.message : String(err) });
    } finally {
      for (const driver of held) await admin.releaseStoreDriverHold(actor, { driver, holder }).catch(() => undefined);
    }
  }
  return pass;
}
