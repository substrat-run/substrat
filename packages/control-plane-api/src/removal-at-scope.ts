/**
 * A removal the platform makes in a scope's own store: a member, a role, a role seat, an entity grant, a
 * capability, the owner's seat. The directory holds no record of these, so nothing sends one again later. A
 * scope that is moved to another script is copied first and routed second, so a removal sent meanwhile could
 * reach only the copy the scope leaves. `removeAtScope` holds each of them to the copy the scope ends up on:
 *
 * 1. while the ledger holds an unfinished move of the scope, the scope's erasure number is raised, before the
 *    send and after it. A move reads that number before it exports, so one that may have exported without the
 *    removal is refused at its load or its route change, and copies again when it is asked for again;
 * 2. the scope's route is read again after the send, and a removal whose scope runs in another script by then
 *    is sent there too. While a move is unfinished it is read before the send as well: the scope the caller read
 *    may be the one an earlier move has since left, and the unfinished one may end on that same script.
 *
 * Every mover writes its ledger entry before it reads the number and before it exports. So with none unfinished
 * after the send, a move that exported without the removal has ended, and the route read after that shows it.
 * With no move open nothing is written: the ledger is read before and after the send, and the route after it.
 */
import type { PlatformActorId, Scope } from '@substrat-run/contracts';
import { ulidFloor, type HostAdmin } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';

/** How many copies one removal is sent to before it answers that it is not certain. */
export const REMOVAL_SENDS_MAX = 3;

/** How far behind its own clock a request looks for moves that began after it: another isolate's clock may be behind. */
const MOVE_CLOCK_MARGIN_MS = 60_000;

/** The most moves of one scope a look reads. More are read as a move not seen before, which sends once more. */
const MOVES_PER_LOOK = 50;

export interface RemovalAtScope<T> {
  /** Send the removal to the deployment `scope` is served from. */
  send: (scope: Scope) => Promise<T>;
  /** Whether an answer says something was taken. Omitted: every answer that is not an error does. */
  removed?: (answer: T) => boolean;
  /**
   * Whether a refused send found nothing left to remove, asked only of a later copy: one exported after the
   * removal holds none of it, and refuses as a repeat is refused. Omitted: every refusal is told.
   */
  nothingLeft?: (error: unknown, scope: Scope) => boolean | Promise<boolean>;
}

export interface RemovalAtScopeDeps {
  admin: Pick<HostAdmin, 'getScopeRecord' | 'listScopeScriptCopies' | 'bumpScopeErasureEpoch'>;
  actor: PlatformActorId;
  /** The script a scope's requests reach: its serving pin, else its bound version's own. */
  routeOf: (scope: Scope) => Promise<string | null>;
}

type Sent<T> = { answer: T } | { error: unknown };

const uncertain = (scope: Scope, why: string, cause?: unknown): ControlPlaneError =>
  new ControlPlaneError(
    503,
    `the removal in scope ${scope.id} is not certain: ${why}. Repeat it: a removal that was already made is not made twice`,
    undefined,
    cause === undefined ? {} : { cause },
  );

/**
 * Make one removal in the copy of `scope` it runs in, and in the one it runs in once that has changed (the
 * module header). Answers with the first copy that took something, else with what the first copy said.
 */
export async function removeAtScope<T>(deps: RemovalAtScopeDeps, scope: Scope, removal: RemovalAtScope<T>): Promise<T> {
  const { admin, actor, routeOf } = deps;
  const { tenantId, id: scopeId } = scope;
  const since = ulidFloor(Date.now() - MOVE_CLOCK_MARGIN_MS);
  const seen = new Set<string>();

  /**
   * The scope's moves: raise its number if one is unfinished (`open`), and answer whether one is `new`. The
   * tenant is named, so a tenant whose ledger is written in its own object first is read there. A finished
   * move is looked for on the script just sent to: two of them (away and back) leave the route as it was.
   */
  const look = async (route: string | null): Promise<{ open: boolean; new: boolean }> => {
    const open = await admin.listScopeScriptCopies(actor, { tenantId, scopeId, state: 'pending', limit: MOVES_PER_LOOK });
    const recent = route === null ? [] : (await admin.listScopeScriptCopies(actor, {
      tenantId, scopeId, limit: MOVES_PER_LOOK, after: { scriptRef: route, moveId: since },
    })).filter((e) => e.scriptRef === route);
    if (open.length > 0) await admin.bumpScopeErasureEpoch(actor, tenantId, scopeId);
    const known = seen.size;
    for (const entry of [...open, ...recent]) seen.add(entry.moveId);
    return { open: open.length > 0, new: seen.size > known };
  };

  const sends: Sent<T>[] = [];
  let at = scope;
  let route = await routeOf(at);
  for (;;) {
    try {
      if ((await look(route)).open) {
        const now = await admin.getScopeRecord(actor, tenantId, scopeId);
        if (now) {
          at = now;
          route = await routeOf(now);
        }
      }
    } catch (cause) {
      if (sends.length === 0) throw cause; // nothing was sent yet
      throw uncertain(scope, 'where the scope runs could not be read before it was sent again', cause);
    }
    const sent: Sent<T> = await removal.send(at).then((answer) => ({ answer }), (error: unknown) => ({ error }));
    sends.push(sent);
    let moved: boolean;
    try {
      // Whatever the send gave: an answer that was lost, or a repeat that found nothing, may be a removal
      // this scope's open move exported without.
      moved = (await look(route)).new;
      const now = await admin.getScopeRecord(actor, tenantId, scopeId);
      if (!now) break; // the scope is gone, and its stores with it
      const next = await routeOf(now);
      moved ||= next !== route;
      at = now;
      route = next;
    } catch (cause) {
      throw 'error' in sent ? sent.error : uncertain(scope, 'where the scope runs could not be read after it', cause);
    }
    if (!moved) break;
    if (sends.length === REMOVAL_SENDS_MAX) throw uncertain(scope, `the scope moved each of the ${REMOVAL_SENDS_MAX} times it was sent`);
  }

  // The copy the scope runs in now is the last one sent to. A copy it has left does not matter any more.
  const last = sends[sends.length - 1]!;
  if (sends.length > 1 && 'error' in last && !(await removal.nothingLeft?.(last.error, at))) throw last.error;
  const told = sends.find((s) => 'answer' in s && (removal.removed?.(s.answer) ?? true)) ?? sends[0]!;
  if ('error' in told) throw told.error;
  return told.answer;
}
