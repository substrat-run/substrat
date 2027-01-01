import type { PlatformActorId, Scope } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { CARRIED_AWAY_KEY, metaValueIn, type HostAdmin } from '@substrat-run/kernel';
import { storeHoldsOwnRows } from './left-copy.js';
import { CLASS_MOVE_MARK_PREFIX, listingOnce, noLongerThere } from './scope-copy-cleanup.js';
import { DataNotWhereServed } from './scope-move-seal.js';
import { carriedAwayTo } from './scope-scripts.js';
import { isRouteMiss, type VerticalClient } from './vertical-client.js';
import type { ClientScope } from './platform-wire.js';
import type { ListNamespaceScriptsFn } from './pruned-marks.js';

/** Where a copy's data went, by its `carried_away` mark's stored value: into the scope's facet, or another script. */
export function carriedAwayPhrase(mark: string | null): string {
  return carriedAwayTo(mark)?.startsWith(CLASS_MOVE_MARK_PREFIX) ? "moved into the scope's facet" : 'carried to another script';
}

/** What the installs of one request have left to wait together. */
export type MoveWaits = { leftMs: number };

/** The stored value of a copy's `carried_away` mark, or null: for one without, and for a script that has no such read. */
export async function sealedMarkOf(holder: VerticalClient, scope: Pick<Scope, 'id'>, retry: <T>(fn: () => Promise<T>) => Promise<T>): Promise<string | null> {
  if (typeof holder.readTombstoneTable !== 'function') return null;
  try {
    const page = await retry(() => holder.readTombstoneTable(scope.id, { table: '_substrat_meta', limit: 100, offset: 0 }));
    return metaValueIn(page.rows, page.columns, CARRIED_AWAY_KEY);
  } catch (e) {
    if (e instanceof ControlPlaneError && (e.status === 404 || e.status === 501)) return null;
    throw e;
  }
}

export interface EarlierMajorsDeps {
  admin: Pick<HostAdmin, 'getVersion'>;
  actor: PlatformActorId;
  /** The client of a script by its name. Without it nothing is asked. */
  resolveRef?: ((ref: string, on: ClientScope | null) => Promise<VerticalClient | undefined>) | undefined;
  /** Every script in the namespace: what says that one is gone. Read once at most. */
  listScripts?: ListNamespaceScriptsFn | undefined;
  /** How a call that failed for now is tried again. Not at all unless given: a request that is itself sent again asks again. */
  retry?: <T>(fn: () => Promise<T>, waits?: MoveWaits) => Promise<T>;
}

export type AskEarlierMajors = (
  scope: Scope, slug: string, serving: { ref: string; earlier?: readonly { ref: string }[] }, to: string, waits?: MoveWaits,
) => Promise<void>;

/**
 * Asked by an adopt, a bind, a rebind and a provisioning sent again before anything is written. A scope with no script on record resolves to the script
 * its app is served from now, and its rows may be in an earlier major's: moved to `to`, it would be served without them. So every script
 * the app is served from is asked for rows, and one with none for the mark of a copy whose data went elsewhere. One
 * that cannot say, or is gone, is never read as empty. An app with no earlier major has one such script, and nothing is
 * asked. Sign-in records are not asked for: an install nobody used yet has an open owner seat and no rows.
 */
export function earlierMajorsQuestion(deps: EarlierMajorsDeps): AskEarlierMajors {
  const { admin, actor, resolveRef, retry = (fn) => fn() } = deps;
  const listed = listingOnce({ listScripts: deps.listScripts });
  return async (scope, slug, serving, to, waits) => {
    if (!serving.earlier?.length || !resolveRef || scope.servingRef) return;
    if (scope.vertical && scope.verticalVersionId && (await admin.getVersion(actor, scope.verticalVersionId, scope.vertical))?.deploymentRef) return;
    const unrecorded = `the platform has no record of the script scope ${scope.id} runs on`;
    const refused = (status: 409 | 503, says: string, why: string) => new DataNotWhereServed(
      status, scope.id, `${unrecorded}, and ${says}. Nothing was changed${status === 503 ? '. Send this again' : ''}`,
      `the platform has no record of the script it runs on, and ${why}, so it is as it was; ${status === 503 ? 'try again' : 'platform staff have to look at it first'}`,
    );
    const holding: string[] = [];
    const left: { ref: string; mark: string }[] = [];
    // Thrown once every script was asked: rows that another one has say more. One that never can say comes before one that cannot now.
    let unsaid: DataNotWhereServed | undefined;
    const silent = (e: DataNotWhereServed): void => { if (!unsaid || unsaid.status === 503) unsaid = e; };
    for (const ref of [...serving.earlier.map((m) => m.ref), serving.ref]) {
      try {
        const holder = await resolveRef(ref, scope);
        if (!holder) throw new ControlPlaneError(404, 'no deployment resolves for it');
        if (await storeHoldsOwnRows(holder, scope, (fn) => retry(fn, waits))) holding.push(ref);
        else {
          const mark = await sealedMarkOf(holder, scope, (fn) => retry(fn, waits));
          if (mark !== null) left.push({ ref, mark });
        }
      } catch (e) {
        const script = `'${ref}', which app '${slug}' is served from,`;
        if (await noLongerThere(listed, ref, e)) {
          silent(refused(409, `${script} is gone: the dispatch namespace has no such script, so nobody can say whether it held rows of the scope, and sending this again does not change that`,
            'a script of the app that may have held its data is gone'));
          continue;
        }
        const said = e instanceof Error ? e.message : String(e);
        // What `retryTransient` tries again is what may pass; any other answer is the same the next time.
        if (!(e instanceof ControlPlaneError) || e.status === 0 || e.status === 408 || e.status === 429 || (e.status >= 500 && e.status !== 501)) {
          silent(refused(503, `${script} could not say whether it holds rows of it (${said})`, 'a script of the app could not say whether it holds its data'));
          continue;
        }
        const tooOld = e.status === 501 || isRouteMiss(e);
        silent(refused(409, `${script} ${tooOld ? 'was built before it could say' : 'does not say'} whether it holds rows of it (${said}), and sending this again does not change that. ` +
          'A release onto that script, built with a current kernel, can say', 'a script of the app cannot say whether it holds its data'));
      }
    }
    if (holding.some((ref) => ref !== to && ref !== serving.ref)) {
      throw refused(409, `its rows are in ${holding.map((ref) => `'${ref}'`).join(' and ')}. App '${slug}' is served from '${serving.ref}' now, and moved to '${to}' the ` +
        "scope would be served without the rows an earlier major's script holds", "an earlier major's script holds its data");
    }
    if (unsaid) throw unsaid;
    // A copy whose data went to the serving script, and is there, is what a move leaves.
    const astray = left.filter(({ mark }) => !(holding.length > 0 && carriedAwayTo(mark) === serving.ref));
    if (astray.length === 0) return;
    const went = ({ ref, mark }: { ref: string; mark: string }): string => {
      const to = carriedAwayTo(mark);
      return `the copy in '${ref}' was ${to === null || to.startsWith(CLASS_MOVE_MARK_PREFIX) ? carriedAwayPhrase(mark) : `carried to '${to}'`} and wiped`;
    };
    throw refused(409, `${astray.map(went).join(', and ')}. Moved to '${to}', the scope may be served without its data`,
      'a script of the app holds only the mark of a copy whose data went elsewhere');
  };
}
