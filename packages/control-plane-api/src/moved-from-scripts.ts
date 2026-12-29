import type { PlatformActorId, ScopeId } from '@substrat-run/contracts';
import type { HostAdmin, ScopeScriptCopy, ScriptHoldScope } from '@substrat-run/kernel';

/** The names one `scriptHolds` read takes at most (kernel `script-holds.ts`); a longer list throws. */
export const MOVED_FROM_NAMES_PER_READ = 20;

/** The rows one statement of that read answers at most; a full page fails the read. */
const MOVED_FROM_ROWS_PER_READ = 5000;

/**
 * A script from before this is older than what the copy ledger covers. The ledger, whose rows are never
 * deleted, was released on 2026-10-09, and this leaves a control plane three weeks to have taken it.
 */
export const MOVES_RECORDED_SINCE = '2026-11-01T00:00:00.000Z';

/** Why a script of `createdAt` stays where it is older than what the ledger covers, or null. */
export function unrecordedMovesRefusal(createdAt: string): string | null {
  // A date that does not read is older than any.
  return Date.parse(createdAt) >= Date.parse(MOVES_RECORDED_SINCE) ? null
    : 'it is older than the record of moves, so staff must look before it is deleted';
}

/**
 * A script stays for as long as a scope moved from it lives, whatever the ledger says of the scope's copy
 * there. An entry of a move TO the script holds it too, also one that was rolled back, since the scope's data
 * may have been loaded there.
 */
export function movedFromRefusal(
  ref: string,
  copies: readonly Pick<ScopeScriptCopy, 'tenantId' | 'scopeId' | 'scriptRef'>[],
  scopes: readonly Pick<ScriptHoldScope, 'id' | 'tenantId' | 'status'>[],
): string | null {
  const living = new Map(scopes.filter((s) => s.status !== 'reaped').map((s) => [`${s.tenantId}/${s.id}`, s.status]));
  const copy = copies.find((c) => c.scriptRef === ref && living.has(`${c.tenantId}/${c.scopeId}`));
  return copy ? `the scope ${copy.scopeId} (${living.get(`${copy.tenantId}/${copy.scopeId}`)}) was moved from it` : null;
}

/**
 * {@link movedFromRefusal} for each of `refs`, read by script name, so a scope that has since moved to
 * another app counts too: which stay, and why. One directory call per {@link MOVED_FROM_NAMES_PER_READ} names.
 * Names whose read fails all stay. `besides`: a scope about to be reaped, which holds none.
 */
export async function movedFromHolds(
  admin: Pick<HostAdmin, 'scriptHolds'>, actor: PlatformActorId, vertical: string, refs: readonly string[], besides?: ScopeId,
): Promise<Map<string, string>> {
  const held = new Map<string, string>();
  for (let i = 0; i < refs.length; i += MOVED_FROM_NAMES_PER_READ) {
    const page = refs.slice(i, i + MOVED_FROM_NAMES_PER_READ);
    try {
      const { copies, scopes } = await admin.scriptHolds(actor, { refs: page, vertical, limit: MOVED_FROM_ROWS_PER_READ });
      for (const ref of page) {
        const why = movedFromRefusal(ref, copies, scopes.filter((s) => s.id !== besides));
        if (why) held.set(ref, why);
      }
    } catch (err) {
      for (const ref of page) held.set(ref, `the scopes moved from it could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return held;
}
