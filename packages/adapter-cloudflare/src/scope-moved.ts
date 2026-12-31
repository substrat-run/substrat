/**
 * What a copy of a scope no longer served answers, before anything of the request ran (`ScopeDO.refuseMovedCopy`):
 * a `conflict` with reason `scope_moved`, which vertical-host turns into `x-substrat-scope-moved` for the router.
 *
 * A method that throws crosses the object's boundary as a bare `Error` carrying only its message. The host knows the
 * refusal by this sentence and rebuilds it, on every call it makes of a scope's object (`knowingMoves`). A store from
 * before it never says the sentence, so an older one keeps the answer it had.
 */
import { SCOPE_MOVED_REASON, scopeMovingOf, substratError } from '@substrat-run/contracts';

export const SCOPE_MOVED_REFUSAL =
  'this copy of the scope is no longer the one served: its data was carried to another script, and nothing of this request ran — send it again';

export function scopeMovedRefusal(): Error {
  return substratError('conflict', SCOPE_MOVED_REFUSAL, { reason: SCOPE_MOVED_REASON });
}

/** The refusal rebuilt from an error that crossed a plain RPC, or null when it is another. */
export function scopeMovedOf(err: unknown): Error | null {
  return err instanceof Error && err.message.endsWith(SCOPE_MOVED_REFUSAL) ? scopeMovedRefusal() : null;
}

/**
 * A scope object's stub whose every call answers a move's two refusals (`scope_moved`, `scope_moving`) with their code
 * and reason, whichever way the method sends its failure. Never thenable, so an async function can return it as itself.
 */
export function knowingMoves<T extends object>(stub: T): T {
  const methods = stub as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  return new Proxy({} as T, {
    get(_target, method) {
      if (typeof method !== 'string' || method === 'then') return undefined;
      return async (...args: unknown[]) => {
        try {
          return await methods[method]!(...args);
        } catch (err) {
          throw scopeMovedOf(err) ?? scopeMovingOf(err) ?? err;
        }
      };
    },
  });
}
