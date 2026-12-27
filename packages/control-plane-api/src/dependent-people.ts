/**
 * The control plane's half of K-63's erasure (#3624): find the apps of a tenant that take their
 * people from the app a person was erased at, and ask each one's door to remove them.
 *
 * A dependent is a scope of the same tenant whose RUNNING version declares `people.master` as the
 * erased scope's vertical (package.json `substrat.people`, carried on the deploy manifest), by the
 * peer rule's spellings: a push pinned to the tenant registers `<tenantSlug>/<slug>`, and the
 * declaration names the bare `<slug>`, as `substrat.calls` does (`samePeerVertical`). The
 * fan-out itself, its ledger and its retry are the kernel's (`reachDependents`,
 * `retryOwedDependentErasures`); this file supplies the directory reads and the deployment call.
 */
import { peopleOfManifestJson, type DependentOwnData, type OwedDependentErasure, type PlatformActorId, type Scope, type ScopeId, type SubjectShredReceipt, type TenantId } from '@substrat-run/contracts';
import { samePeerVertical, type DependentScope, type HostAdmin } from '@substrat-run/kernel';
import { runningVersionOf } from './platform-scope-stores.js';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { VerticalClient } from './vertical-client.js';

/** A page of versions read while judging a scope whose serving script names no version. */
const VERSION_PAGE = 100;

/**
 * The dependent scopes of `master`'s tenant: each one whose running version declares
 * `people.master` as `master`'s app. Read BEFORE anything is erased, so a directory read that fails
 * refuses the erasure whole rather than leaving a dependent off it.
 *
 * A scope served by a script that resolves to no version may still run a door holding the person,
 * so it is never skipped on that ground. It is judged by every version its app has pushed: if any
 * declares `master`'s app as its master, the scope is a dependent (held as owed, and asked until it
 * answers); if none does, no version of it could have kept that person. A scope never bound to a
 * version has run no door, and holds no one's rows.
 */
export async function dependentsOf(
  admin: Pick<HostAdmin, 'listScopes' | 'verticalServing' | 'versionManifest' | 'listVersions' | 'getTenant'>,
  actor: PlatformActorId,
  master: Pick<Scope, 'id' | 'tenantId' | 'vertical'>,
): Promise<DependentScope[]> {
  if (!master.vertical) return [];
  const masterApp = master.vertical;
  // Read before any scope, so a tenant that cannot be read refuses the erasure whole (as above).
  const tenantSlug = (await admin.getTenant(actor, master.tenantId))?.slug ?? null;
  const manifests = new Map<string, Promise<string | null>>();
  const manifestOf = (vertical: string, versionId: string) => {
    const key = `${vertical}@${versionId}`;
    if (!manifests.has(key)) manifests.set(key, admin.versionManifest(actor, vertical, versionId));
    return manifests.get(key)!;
  };
  const declares = async (vertical: string, versionId: string) => {
    const declared = peopleOfManifestJson(await manifestOf(vertical, versionId))?.master;
    return declared !== undefined && samePeerVertical(masterApp, declared, tenantSlug);
  };
  const anyVersion = new Map<string, Promise<boolean>>();
  const anyVersionDeclares = (vertical: string) => {
    if (!anyVersion.has(vertical)) {
      anyVersion.set(vertical, (async () => {
        let cursor: string | undefined;
        for (;;) {
          const page = await admin.listVersions(actor, vertical, { limit: VERSION_PAGE, ...(cursor ? { cursor } : {}) });
          for (const version of page) if (await declares(vertical, version.id)) return true;
          if (page.length < VERSION_PAGE) return false;
          cursor = page.at(-1)!.id;
        }
      })());
    }
    return anyVersion.get(vertical)!;
  };

  const dependents: DependentScope[] = [];
  for (const scope of await admin.listScopes(actor, { tenantId: master.tenantId })) {
    if (scope.id === master.id || !scope.vertical || scope.vertical === masterApp || scope.status === 'reaped') continue;
    const { versionId } = await runningVersionOf(admin, actor, scope);
    const dependent = versionId
      ? await declares(scope.vertical, versionId)
      : Boolean(scope.servingRef) && (await anyVersionDeclares(scope.vertical));
    if (dependent) dependents.push({ vertical: scope.vertical, scopeId: scope.id });
  }
  return dependents;
}

/**
 * Ask the deployment that serves a dependent scope to erase a person there. A scope the directory
 * no longer has, or that no deployment serves, is not reached: it stays owed, and the reason says so.
 */
export function erasePersonAtScope(deps: {
  admin: Pick<HostAdmin, 'getScopeRecord' | 'bumpScopeErasureEpoch'>;
  actor: PlatformActorId;
  deploymentOf: (scope: Scope) => Promise<Pick<VerticalClient, 'erasePerson'> | undefined>;
}): (owed: Pick<OwedDependentErasure, 'tenantId' | 'scopeId'>, principal: string) => Promise<unknown> {
  return async ({ tenantId, scopeId }, principal) => {
    const scope = await deps.admin.getScopeRecord(deps.actor, tenantId as TenantId, scopeId as ScopeId);
    if (!scope) throw new Error(`scope ${scopeId} is not in the directory`);
    const deployment = await deps.deploymentOf(scope);
    if (!deployment) throw new Error(`no deployment serves scope ${scopeId}`);
    const outcome = await deployment.erasePerson({ tenantId, scopeId, principal }).catch((err: unknown) => {
      // A deployment with no door (404: pushed before the route; 501: its version wires none) is told apart from one
      // that is down, by a mark at the head of the reason the ledger keeps (`doorWaitOf`).
      if (err instanceof ControlPlaneError && (err.status === 404 || err.status === 501)) {
        throw new Error(`${DOOR_MISSING}: ${err.message}`);
      }
      throw err;
    });
    // The person's rows in the dependent scope changed, so its erasure epoch moves — after the
    // rows, and before the caller counts the erasure done. A failure here leaves the erasure owed,
    // and the retry bumps again.
    await deps.admin.bumpScopeErasureEpoch(deps.actor, tenantId as TenantId, scopeId as ScopeId);
    return outcome;
  };
}

/** K-63: why a dependent's own data waits: its door has not answered, and the door goes first. */
export const OWN_DATA_AFTER_DOOR = "waiting for the app's people door, which goes first";

/** The mark heading a door's reason when the app's deployment runs no people door at all (404 or 501). */
export const DOOR_MISSING = 'door-missing';
/** The mark heading a door's reason when it did not answer for any other reason: down, or out of reach. */
export const DOOR_DOWN = 'door-down';

/**
 * Why a dependent's own data is owed, read off the reason the ledger keeps: `door-missing` (the app's version runs no
 * people door; only a version with one ends it), `door-down` (the door did not answer; it passes), or `erasure` (the
 * door answered and the erasure itself did not land).
 */
export function ownDataWaitOf(reason: string): 'door-missing' | 'door-down' | 'erasure' {
  if (reason.startsWith(`${DOOR_MISSING}: `)) return 'door-missing';
  if (reason.startsWith(`${DOOR_DOWN}: `)) return 'door-down';
  return 'erasure';
}

/** The reason a dependent's own data waits on its door, from the door's own reason, its kind at the head. */
export function ownDataWaitReason(doorError: string): string {
  const missing = doorError.startsWith(`${DOOR_MISSING}: `);
  const detail = missing ? doorError.slice(DOOR_MISSING.length + 2) : doorError;
  return `${missing ? DOOR_MISSING : DOOR_DOWN}: ${OWN_DATA_AFTER_DOOR}: ${detail}`;
}

/**
 * K-63: a dependent's own data as its scope's erasure receipt shows it. `nothing-declared` when the version it ran
 * declares no erasure of its own (no entity naming the person, no hook), so a receipt never says `erased` for rows
 * nobody looked at: the payloads, the key and the tombstone are still counted.
 */
export function ownDataOfReceipt(receipt: Pick<SubjectShredReceipt, 'eventsRedacted' | 'verticalRows' | 'hookRows' | 'keyDestroyed'>): DependentOwnData {
  if (receipt.verticalRows.length === 0 && receipt.hookRows.length === 0) {
    return { outcome: 'nothing-declared', eventsRedacted: receipt.eventsRedacted, keyDestroyed: receipt.keyDestroyed };
  }
  const rowsErased = [...receipt.verticalRows, ...receipt.hookRows].reduce((n, r) => n + r.rows, 0);
  return { outcome: 'erased', eventsRedacted: receipt.eventsRedacted, rowsErased, keyDestroyed: receipt.keyDestroyed };
}

/**
 * K-63: whether a scope's running version takes its people from another app, so an owed erasure at it is a dependent's
 * own data, which the pass tries at the depth its master's erasure tried it (one level: `shredOnce`'s `ownData`).
 */
export async function takesPeopleFromAnother(
  admin: Pick<HostAdmin, 'verticalServing' | 'versionManifest' | 'listVersions'>,
  actor: PlatformActorId,
  scope: Scope,
): Promise<boolean> {
  if (!scope.vertical) return false;
  const { versionId } = await runningVersionOf(admin, actor, scope);
  if (!versionId) return false;
  return peopleOfManifestJson(await admin.versionManifest(actor, scope.vertical, versionId))?.master !== undefined;
}
