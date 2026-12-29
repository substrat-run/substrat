/**
 * What a copy of a scope no longer served answers, before anything of the request ran (`ScopeDO.refuseMovedCopy`):
 * a `conflict` with reason `scope_moved`, which vertical-host turns into `x-substrat-scope-moved` for the router.
 *
 * `migrate`, the host's first call when it opens a door, is a plain RPC, so the refusal crosses it as a bare
 * `Error` carrying only its message. The host knows it by this sentence and rebuilds it (`scopeMovedOf`). A store
 * from before it never says the sentence, so an older one keeps the answer it had.
 */
import { SCOPE_MOVED_REASON, substratError } from '@substrat-run/contracts';

export const SCOPE_MOVED_REFUSAL =
  'this copy of the scope is no longer the one served: its data was carried to another script, and nothing of this request ran — send it again';

export function scopeMovedRefusal(): Error {
  return substratError('conflict', SCOPE_MOVED_REFUSAL, { reason: SCOPE_MOVED_REASON });
}

/** The refusal rebuilt from an error that crossed a plain RPC, or null when it is another. */
export function scopeMovedOf(err: unknown): Error | null {
  return err instanceof Error && err.message.endsWith(SCOPE_MOVED_REFUSAL) ? scopeMovedRefusal() : null;
}
