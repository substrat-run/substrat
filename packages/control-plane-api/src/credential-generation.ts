import {
  SOURCE_CREDENTIAL_GENERATION_KEY,
  storedCredentialGeneration,
  substratError,
  type ConnectionId,
  type StoredCredentialGeneration,
  type TenantId,
} from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';

/** How many times a rotation tries to raise the generation while another writer raises it too. */
const GENERATION_ATTEMPTS = 5;

/** The refusal of a rotation whose connection holds a generation that cannot be read. */
export const GENERATION_UNREADABLE =
  "the connection's key generation cannot be read, so no new key was written; disconnect the connection and connect it again";
/** Whether `e` is {@link raiseCredentialGeneration}'s refusal of a generation it cannot read. */
export const isGenerationUnreadable = (e: unknown): boolean =>
  (e as { code?: unknown } | null)?.code === 'conflict' && String((e as { message?: unknown }).message ?? '').includes(GENERATION_UNREADABLE);

/**
 * #4315 (B3, C1): raise a connection's credential generation, before its new credential is written, and answer
 * the value written. Called by every rotation a person or an app makes, never by a token refresh. A choice of
 * mode made for an earlier credential then reads `read`; a crash between this and the credential's write reads
 * `read` too, which is the safe side. A compare-and-set, so two rotations never answer one generation.
 */
export async function raiseCredentialGeneration(
  host: ScopeHost,
  connectionId: ConnectionId,
  of: { tenantId: TenantId },
  now: () => number = Date.now,
): Promise<StoredCredentialGeneration> {
  for (let attempt = 0; attempt < GENERATION_ATTEMPTS; attempt++) {
    const held = await host.admin.getConnectorState(connectionId, SOURCE_CREDENTIAL_GENERATION_KEY, of);
    const current = storedCredentialGeneration.safeParse(held);
    // A value that does not read as a generation is never started again at 1: a choice recorded for an earlier
    // generation 1 would then count for the new key. Nothing is written; disconnecting the connection and
    // connecting again gives a new connection, with no state.
    if (held !== null && held !== undefined && !current.success) throw substratError('conflict', GENERATION_UNREADABLE);
    const next = storedCredentialGeneration.parse({ generation: (current.success ? current.data.generation : 0) + 1, rotatedAt: new Date(now()).toISOString() });
    if (await host.admin.swapConnectorState(connectionId, SOURCE_CREDENTIAL_GENERATION_KEY, held, next, of)) return next;
  }
  throw substratError('unavailable', 'the connection is being written by another call; try again in a moment');
}

/**
 * #4315 (K1): after the credential's write, whether the generation this rotation raised is still the
 * connection's. Another rotation's raise between this one's and its write means the credential written last
 * may not be the one that raise was for, so whatever was chosen for it must not stand: the generation is
 * raised once more, every choice made for either reads `read`, and this rotation answers none.
 */
export async function confirmCredentialGeneration(
  host: ScopeHost,
  connectionId: ConnectionId,
  raised: StoredCredentialGeneration,
  of: { tenantId: TenantId },
  now: () => number = Date.now,
): Promise<StoredCredentialGeneration | null> {
  const held = storedCredentialGeneration.safeParse(await host.admin.getConnectorState(connectionId, SOURCE_CREDENTIAL_GENERATION_KEY, of));
  if (held.success && held.data.generation === raised.generation) return raised;
  await raiseCredentialGeneration(host, connectionId, of, now);
  return null;
}
