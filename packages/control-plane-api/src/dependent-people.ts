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
import { errorCodeOf, peopleOfManifestJson, shredStatusNoteOf, type DependentErasure, type DependentNotReached, type DependentOwnData, type OwedDependentErasure, type PlatformActorId, type Scope, type ScopeId, type SubjectShredReceipt, type TenantId } from '@substrat-run/contracts';
import { samePeerVertical, type DependentScope, type HostAdmin } from '@substrat-run/kernel';
import { RunningVersionNotOnRecord, runningVersionOf } from './platform-scope-stores.js';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { followBinding, changePeople, type ScopeMark, type ScopeMarks } from './sign-in-record.js';
import type { VerticalClient } from './vertical-client.js';

/** A page of versions read while judging a scope whose serving script names no version. */
const VERSION_PAGE = 100;

/**
 * The dependent scopes of `master`'s tenant: each one whose running version declares `people.master` as `master`'s app,
 * then each one whose version declares one of THOSE apps, and so on to the end of the chain (an add-on of an add-on holds
 * the person under the same id when the app between hands its people on as it got them). Read BEFORE anything is
 * erased, from the directory and the pushed manifests alone, so a directory read that fails refuses the erasure whole
 * rather than leaving a dependent off it, and an app down in the middle of the chain hides none behind it.
 *
 * A scope is reached once, and never one of `master`'s own app: two apps naming each other end the walk where it began.
 * A scope further down than `master`'s own dependents carries `via`, the app it takes its people from.
 *
 * A scope served by a script that resolves to no version may still run a door holding the person,
 * so it is never skipped on that ground. It is judged by every version its app has pushed: if any
 * declares an app of the chain as its master, the scope is a dependent (held as owed, and asked until it
 * answers); if none does, no version of it could have kept that person. A scope never bound to a
 * version has run no door, and holds no one's rows. A reaped scope (an app uninstalled) holds nothing and is not one, but
 * it is still a link: the version it last ran is read, and the apps that take their people from its app are reached
 * through it. An app whose every install is gone from the directory altogether is no link.
 *
 * An uninstalled install whose last version is gone too is a link that cannot be read: whose people it took is not known,
 * and no retry will tell. That one `not_found` does not refuse the erasure. What a live app behind it holds is then not
 * known either, so nothing is erased there on a guess: each scope only such a link leads to is named in `notReached`,
 * whichever app the person is erased at. Every other failed read refuses the erasure whole, a live install's missing
 * version included: that install may hold the person.
 *
 * A link through the past (an uninstalled install's last version, or every version of an app whose running one cannot be
 * read) leads on only while no live install of the same app names a different master: the app's people now come from
 * elsewhere, so the walk does not follow the old one, at any level: a scope judged by its past is not taken through
 * such a link, the master's own dependents included, since the person may be held there under the app it takes its
 * people from now. A scope judged by its past that no live install contradicts is taken, as before. Every scope that
 * only a contradicted link leads to is named in `notReached` too (when given), with its reason; a scope any link that
 * holds leads to is reached. The result does not depend on the order the scopes are listed in.
 */
export async function dependentsOf(
  admin: Pick<HostAdmin, 'listScopes' | 'verticalServing' | 'versionManifest' | 'listVersions' | 'getTenant'>,
  actor: PlatformActorId,
  master: Pick<Scope, 'id' | 'tenantId' | 'vertical'>,
  notReached?: DependentNotReached[],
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
  const masterOf = async (vertical: string, versionId: string) => peopleOfManifestJson(await manifestOf(vertical, versionId))?.master;
  /** Every master any version of an app has declared. */
  const anyVersion = new Map<string, Promise<string[]>>();
  const anyVersionMasters = (vertical: string) => {
    if (!anyVersion.has(vertical)) {
      anyVersion.set(vertical, (async () => {
        const found = new Set<string>();
        let cursor: string | undefined;
        for (;;) {
          const page = await admin.listVersions(actor, vertical, { limit: VERSION_PAGE, ...(cursor ? { cursor } : {}) });
          for (const version of page) {
            const declared = await masterOf(vertical, version.id);
            if (declared !== undefined) found.add(declared);
          }
          if (page.length < VERSION_PAGE) return [...found];
          cursor = page.at(-1)!.id;
        }
      })());
    }
    return anyVersion.get(vertical)!;
  };

  // What each scope of the tenant takes its people from, read once. `past`: judged by a version that no longer runs.
  const candidates: { scope: Scope; masters: string[]; link: boolean; past: boolean }[] = [];
  /** What the live installs of each app name as their master now, by the version each runs. */
  const liveMasters = new Map<string, string[]>();
  /** The uninstalled installs whose last version is gone: whose people each took is not known. */
  const unknown: { scopeId: string; vertical: string }[] = [];
  for (const scope of await admin.listScopes(actor, { tenantId: master.tenantId })) {
    if (scope.id === master.id || !scope.vertical || scope.vertical === masterApp) continue;
    if (scope.status === 'reaped') {
      let last: string | undefined;
      try {
        last = scope.verticalVersionId ? await masterOf(scope.vertical, scope.verticalVersionId) : undefined;
      } catch (err) {
        if (errorCodeOf(err) !== 'not_found') throw err;
        unknown.push({ scopeId: scope.id, vertical: scope.vertical });
      }
      if (last !== undefined) candidates.push({ scope, masters: [last], link: true, past: true });
      continue;
    }
    const { versionId } = await runningVersionOf(admin, actor, scope);
    if (versionId) {
      const now = await masterOf(scope.vertical, versionId).catch((err: unknown) => {
        throw errorCodeOf(err) === 'not_found' ? new RunningVersionNotOnRecord(scope) : err;
      });
      if (now === undefined) continue;
      liveMasters.set(scope.vertical, [...(liveMasters.get(scope.vertical) ?? []), now]);
      candidates.push({ scope, masters: [now], link: false, past: false });
      continue;
    }
    const masters = scope.servingRef ? await anyVersionMasters(scope.vertical) : [];
    if (masters.length > 0) candidates.push({ scope, masters, link: false, past: true });
  }

  /**
   * The past link a walk that follows links that do not hold went through: its scope and app, and the app it named with
   * what a live install names now; neither for one whose version is gone (`unknown`).
   */
  type Block = { scopeId: string; vertical: string; named?: { from: string; now: string } };
  // The chain, app by app from the master's: each app's dependents, then theirs. An app is walked once. `followPast`
  // also follows a past link a live install contradicts, which finds everything any link leads to, and each scope it
  // takes carries the first such link on the way to it. Once the chain has ended it goes on from each app of `unknown`
  // the chain did not meet, as if that one had led there.
  const walk = (followPast: boolean) => {
    const taken: (DependentScope & { block?: Block })[] = [];
    const reached = new Set<string>();
    const apps = [masterApp];
    const blockOf = new Map<string, Block | undefined>([[masterApp, undefined]]);
    for (let i = 0; ; i += 1) {
      if (i === apps.length) {
        const next = followPast ? unknown.find((u) => !apps.includes(u.vertical)) : undefined;
        if (!next) return taken;
        apps.push(next.vertical);
        blockOf.set(next.vertical, next);
      }
      const app = apps[i]!;
      for (const { scope, masters, link, past } of candidates) {
        if (scope.vertical === app || !masters.some((m) => samePeerVertical(app, m, tenantSlug))) continue;
        // A past link a live install of the same app contradicts leads nowhere through this app, at every level: the
        // person may be held there under the app it takes its people from now, which nobody asked to erase them.
        const contradicting = past ? (liveMasters.get(scope.vertical!) ?? []).find((m) => !samePeerVertical(app, m, tenantSlug)) : undefined;
        if (contradicting !== undefined && !followPast) continue;
        const block = blockOf.get(app) ?? (contradicting === undefined ? undefined : { scopeId: scope.id, vertical: scope.vertical!, named: { from: app, now: contradicting } });
        // Taken once, at the first app that takes it; a scope taken already may still lead on, through a link that holds.
        if (!reached.has(scope.id)) {
          reached.add(scope.id);
          if (!link) taken.push({ vertical: scope.vertical!, scopeId: scope.id, ...(i === 0 ? {} : { via: app }), ...(block ? { block } : {}) });
        }
        if (!apps.includes(scope.vertical!)) {
          apps.push(scope.vertical!);
          blockOf.set(scope.vertical!, block);
        }
      }
    }
  };
  const dependents = walk(false).map(({ block: _block, ...d }) => d);
  // What only a contradicted past link, or one that cannot be read, leads to is named, never left out in silence; what
  // any link that holds leads to is reached. An uninstalled link holds nothing itself, so it is named only through the
  // apps behind it. The reason names the install whose past link it was, and, where that link is known, what the live
  // install of that app takes its people from now.
  if (notReached) {
    const reachedIds = new Set(dependents.map((d) => d.scopeId as string));
    for (const d of walk(true)) {
      if (reachedIds.has(d.scopeId)) continue;
      const via = d.via ?? masterApp;
      const block = d.block!;
      notReached.push({
        vertical: d.vertical,
        scopeId: d.scopeId,
        via,
        reason: notReachedReason(d.scopeId, via, block),
      });
    }
  }
  return dependents;
}

/** Why a scope only a link that does not hold leads to was not reached, and how to erase the person there. */
function notReachedReason(scopeId: string, via: string, { scopeId: link, vertical, named }: { scopeId: string; vertical: string; named?: { from: string; now: string } }): string {
  if (!named) {
    return `not reached: it takes its people from ${via}${via === vertical ? '' : `, which takes them from ${vertical} or through it`}, and the version of ${vertical} that would say whose people it took is gone (scope ${link}, an uninstalled install), so whether this erasure's person is here is not known. To erase the person here, erase them at this app itself`;
  }
  return link === scopeId
    ? `not reached: its running version cannot be read and only an earlier one took its people from ${named.from}, while a live install of ${vertical} takes them from ${named.now}. To erase the person there, erase them at the app it takes its people from now, or at this app itself`
    : `not reached: it takes its people from ${via}, which this chain reaches only through a past link of ${vertical} (scope ${link}: an uninstalled install, or a version that cannot be read, that took its people from ${named.from}), while a live install of ${vertical} takes them from ${named.now}. To erase the person there, erase them at the app ${via} takes its people from now, or at this app itself`;
}

/**
 * Ask the deployment that serves a dependent scope to erase a person there. A scope the directory
 * no longer has, or that no deployment serves, is not reached: it stays owed, and the reason says so. So does one
 * that is being moved (`changePeople`): nothing was erased there, and the next try asks where it then runs.
 */
export function erasePersonAtScope<C extends Pick<VerticalClient, 'erasePerson'>>(deps: {
  admin: Pick<HostAdmin, 'getScopeRecord' | 'bumpScopeErasureEpoch' | ScopeMarks>;
  actor: PlatformActorId;
  /** `MOVE_WAIT_MS` unless given (`whileNotMoving`). */
  moveWaitMs?: number;
  deploymentOf: (scope: Scope) => Promise<C | undefined>;
  /**
   * K-67: keeps what the door removes and the person's own data is still erased by (`ControlPlaneApi.keepStoreActors`),
   * at the very deployment the door is then asked at. A throw leaves the door not asked and the erasure owed: a later
   * try can find them only while the door has not removed them. A plane with scope stores passes it.
   */
  beforeDoor?: (at: { scope: Scope; principal: string; deployment: C }) => Promise<void>;
}): (owed: Pick<OwedDependentErasure, 'tenantId' | 'scopeId'>, principal: string) => Promise<unknown> {
  return async ({ tenantId, scopeId }, principal) => {
    const scope = await deps.admin.getScopeRecord(deps.actor, tenantId as TenantId, scopeId as ScopeId);
    if (!scope) throw new Error(`scope ${scopeId} is not in the directory`);
    const deployment = await deps.deploymentOf(scope);
    if (!deployment) throw new Error(`no deployment serves scope ${scopeId}`);
    const follow = followBinding(deps, scope, deployment, deps.deploymentOf);
    const at = async (mark: ScopeMark | null): Promise<C> => {
      const instance = await follow(mark);
      // 409: nothing was sent, so the mark ends here, and it is never read as an app that runs no door.
      await deps.beforeDoor?.({ scope, principal, deployment: instance }).catch((err: unknown) => {
        throw new ControlPlaneError(409, `its people door was not asked: ${err instanceof Error ? err.message : String(err)}`);
      });
      return instance;
    };
    const outcome = await changePeople(deps, scope.tenantId, scope.id, at, (instance) =>
      instance.erasePerson({ tenantId, scopeId, principal }),
    ).catch((err: unknown) => {
      // A deployment with no door (501: its version wires none; 404: pushed before the route existed) is told apart
      // from one that is down, by a mark at the head of the reason the ledger keeps (`ownDataWaitOf`). Every 404 is a
      // missing door, a problem document or not: the door's word that it holds no one under the id is its 200 with
      // zero counts, never a 404.
      if (err instanceof ControlPlaneError && (err.status === 501 || err.status === 404)) {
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

/**
 * The reason the kernel's hold writes on a ledger row before its first try, door rows and own-data rows alike (the
 * `hold` statement of `owedLedgerSql`, kernel `dependent-erasure.ts`: `last_error` 'not asked yet', `attempts` 0).
 */
export const OWED_NOT_ASKED = 'not asked yet';

/**
 * A ledger row held and never tried: `attempts` 0 AND the hold's own reason. `attempts` alone is not enough, since a try
 * deferred behind its door counts no attempt and writes its own reason: that row has an answer, and keeps it.
 */
export function heldNeverTried(row: { readonly attempts?: number; readonly reason: string }): boolean {
  return row.attempts === 0 && row.reason === OWED_NOT_ASKED;
}

/** K-63: an own-data row's reason, read after its people door has answered: what it waits for now. */
export const OWN_DATA_DOOR_ANSWERED = "the app's people door has answered since this row's last try; its own data is erased at the row's next try";

/**
 * K-63, read side only: an owed row's reason as the newest answer gives it. A row that waits on its app's people door
 * (`door-down`, or `door-missing` before any round) keeps the door's reason from when it last tried; the door's own ledger
 * row is its latest answer (rewritten at each try, gone once the door answers). So: no door row left for the person and
 * scope, and the door has answered since (`OWN_DATA_DOOR_ANSWERED`); a door row tried since with other words, and those
 * are newer. A door row held and never tried (`heldNeverTried`) is no answer, and changes nothing.
 * A row that waits on nothing, or one that has had a no-door round (its counts are in its reason), is left as it is.
 * Nothing is written: the row's own reason changes at its next try, as before.
 */
export function owedReasonNow(
  row: { readonly subjectId: string; readonly scopeId: string; readonly reason: string },
  doors: readonly { readonly subjectId: string; readonly scopeId: string; readonly reason: string; readonly attempts: number }[],
): string {
  const kind = ownDataWaitOf(row.reason);
  if (kind === 'erasure' || ownDataRoundsOf(row.reason) > 0) return row.reason;
  const door = doors.find((d) => d.subjectId === row.subjectId && d.scopeId === row.scopeId);
  if (!door) return OWN_DATA_DOOR_ANSWERED;
  if (heldNeverTried(door)) return row.reason;
  const now = ownDataWaitReason(door.reason);
  return now === row.reason ? row.reason : now;
}

/** `owedReasonNow` over a tenant's ledgers: the own-data rows' reasons as the newest answer gives them. */
export function owedLedgersNow<E extends { subjectId: string; scopeId: string; reason: string }, D extends { subjectId: string; scopeId: string; reason: string; attempts: number }>(
  ledgers: { erasures: readonly E[]; dependents: readonly D[] },
): { erasures: E[]; dependents: D[] } {
  return { erasures: ledgers.erasures.map((e) => ({ ...e, reason: owedReasonNow(e, ledgers.dependents) })), dependents: [...ledgers.dependents] };
}

/**
 * K-63: a dependent whose app runs no people door cannot let the erased person in again (its people come from the
 * master, whose door is closed first), so its own data is erased at once rather than waiting on a door that may never
 * come. A sign-in answered before the erasure is still let in until its kept answer expires (`PEOPLE_TTL_SECONDS` at
 * most) and may write in that time, so the data is erased once more on the next try, which the owed ladder puts after
 * that bound, and once more when the door first answers. The rounds done so far are kept in the row's reason.
 */
export const OWN_DATA_ERASED_ONCE = 'erased at once; erased again once a sign-in kept from before has run out, and once more when its people door first answers';
export const OWN_DATA_ERASED_TWICE = 'erased at once and again after a kept sign-in ran out; erased once more when its people door first answers';

/** How many rounds a dependent with no door has had of its own data, read off its owed row's reason. */
export function ownDataRoundsOf(reason: string): 0 | 1 | 2 {
  if (reason.startsWith(`${DOOR_MISSING}: ${OWN_DATA_ERASED_TWICE}`)) return 2;
  if (reason.startsWith(`${DOOR_MISSING}: ${OWN_DATA_ERASED_ONCE}`)) return 1;
  return 0;
}

/** The reason kept after a round of a dependent's own data erased with no door: the round, what it found, the door's own reason. */
export function ownDataRoundReason(round: 1 | 2, found: DependentOwnData | null, doorError: string): string {
  const detail = doorError.startsWith(`${DOOR_MISSING}: `) ? doorError.slice(DOOR_MISSING.length + 2) : doorError;
  const counts = found === null ? ''
    : found.outcome === 'erased' ? ` (${found.eventsRedacted} event payloads, ${found.rowsErased} rows)`
    : found.outcome === 'nothing-declared' ? ` (${found.eventsRedacted} event payloads; the version declares no erasure of its own)`
    : '';
  return `${DOOR_MISSING}: ${round === 1 ? OWN_DATA_ERASED_ONCE : OWN_DATA_ERASED_TWICE}${counts}: ${detail}`;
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
export function ownDataOfReceipt(
  receipt: Pick<SubjectShredReceipt, 'eventsRedacted' | 'verticalRows' | 'hookRows' | 'keyDestroyed' | 'remaining' | 'remainingNotes'>
    & Partial<Pick<SubjectShredReceipt, 'intentsRedacted' | 'unreachedEntities' | 'undeclared' | 'kept' | 'jobRunsRedacted' | 'storeErasures'>>,
): DependentOwnData {
  // The words the master's status carries beside `done`, over the app's own receipt: a line that reads done says what was
  // kept. Pointed at the app's own status, since the receipt the line's reader holds is the master's.
  const note = shredStatusNoteOf(receipt, 'dependent');
  // What the platform erased under the id beside the app's own rows and events: its stores' records, intents and job runs.
  const also = (receipt.intentsRedacted ?? 0) + (receipt.jobRunsRedacted ?? 0) + (receipt.storeErasures ?? []).reduce((n, e) => n + e.erased, 0);
  const alsoErased = also > 0 ? { alsoErased: also } : {};
  if (receipt.verticalRows.length === 0 && receipt.hookRows.length === 0) {
    return { outcome: 'nothing-declared', eventsRedacted: receipt.eventsRedacted, keyDestroyed: receipt.keyDestroyed, ...alsoErased, note };
  }
  const rowsErased = [...receipt.verticalRows, ...receipt.hookRows].reduce((n, r) => n + r.rows, 0);
  return { outcome: 'erased', eventsRedacted: receipt.eventsRedacted, rowsErased, keyDestroyed: receipt.keyDestroyed, ...alsoErased, note };
}

/**
 * K-63: the receipt's word for an app further down the chain (`via`) whose door knew no login and no seat under the
 * person's id and whose own erasure found nothing under it: the app between may know the person by an id of its own,
 * which no erasure under this id reaches. Any other line is as its own data shows it.
 */
export function ownDataSeenAt(door: DependentErasure, ownData: DependentOwnData): DependentOwnData {
  if (door.via === undefined || door.outcome !== 'erased' || door.logins > 0 || door.seats > 0 || (door.profiles ?? 0) > 0) return ownData;
  const foundNothing = ownData.outcome === 'erased'
    ? ownData.eventsRedacted === 0 && ownData.rowsErased === 0 && ownData.alsoErased === undefined
    : ownData.outcome === 'nothing-declared' && ownData.eventsRedacted === 0 && ownData.alsoErased === undefined;
  return foundNothing ? { outcome: 'not-found', reason: notFoundReason(door.via) } : ownData;
}

/** Why a line further down the chain says `not-found`, naming the app the person's id came through. */
export function notFoundReason(via: string): string {
  return `nothing was found under the person's id here: no login, no seat and no data. This app takes its people from '${via}', ` +
    'which may know the person by an id of its own; an erasure under this id does not reach that one';
}
