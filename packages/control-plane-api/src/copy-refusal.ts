/**
 * Why a fork's delete that asked for a copy (#5537) failed, where a person may then be offered to delete it without
 * one. Read by the console and the dashboard alike; browser-safe.
 *
 * - `refused`: the plane marked its own copy refusal `copyRefused`. The fork was not deleted.
 * - `unanswered`: no answer came from the plane (no status, or a 5xx that is not its problem document), so the fork
 *   may have been deleted, or may still be. Offered too: a copy that always runs the request out of time or memory
 *   would otherwise leave a fork nobody could delete. A screen must not say it was kept.
 */
import { ControlPlaneError } from '@substrat-run/control-plane-client';

/**
 * How many days the copy of a fork deleted through `POST …/scopes/:scope/delete` is kept (#5537), every other copy of
 * that fork with it. Its own number, apart from a deleted app's window (K-84), so it can be chosen on its own.
 */
export const FORK_DELETE_COPY_DAYS = 30;

export type CopyRefusal = 'refused' | 'unanswered';

export function copyRefusalOf(e: unknown): CopyRefusal | null {
  if (!(e instanceof ControlPlaneError)) return null;
  const body = (e.body ?? null) as { copyRefused?: unknown; status?: unknown } | null;
  if (body?.copyRefused === true) return 'refused';
  return e.status === 0 || (e.status >= 500 && typeof body?.status !== 'number') ? 'unanswered' : null;
}
