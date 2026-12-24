import {
  CONNECTOR_SEND_NONCE_PREFIX,
  CONNECTOR_SEND_NONCE_WINDOW_SECONDS,
  connectorSendNonceConsume,
  type ConnectorNonceRole,
  type ConnectorSendNonceAnswer,
  z,
} from '@substrat-run/contracts';
import type { FirstPartyConnectionState } from './first-party-connections.js';

/**
 * The platform's half of a nonce for `send` over a hop (docs/rfc/connector-scripts.md §5.2, owner decision
 * 2026-12-08): claimed before the call, consumed by the script's door, closed when the call answers.
 *
 * Every record lives in the CONNECTION's own state, under `substrat:send-nonce:<nonce>`, the way a carried
 * call's lease is kept: no table, no column and no store of its own. That is also what makes a nonce
 * one connection's: a consume asked for another connection reads that connection's state, where the
 * nonce does not exist. A record names the role and the digest of the exact body it was claimed for, and
 * an instant (`until`) one window after the claim: a claimed record is consumable until then, a spent one
 * is kept until then, and both are removed after it by the next claim on the same connection, so no
 * alarm and no pass over every connection is needed.
 */

const record = z
  .object({
    status: z.enum(['claimed', 'spent']),
    role: z.string(),
    digest: z.string(),
    until: z.string(),
  })
  .strict();
type NonceRecord = z.infer<typeof record>;

const keyOf = (nonce: string) => `${CONNECTOR_SEND_NONCE_PREFIX}${nonce}`;

/**
 * Claim `nonce` for one call on this connection, bound to the digest of the exact body the call will be
 * sent as. A nonce already on record is never reclaimed (the swap expects no row), so two claims of one
 * value cannot both hold. Records whose window has passed are removed on the way.
 */
export async function claimConnectorNonce(
  state: FirstPartyConnectionState,
  claim: { nonce: string; digest: string; role: ConnectorNonceRole },
  io: { now?: () => number; windowMs?: number } = {},
): Promise<void> {
  const now = (io.now ?? Date.now)();
  await purgeConnectorNonces(state, now);
  const value: NonceRecord = {
    status: 'claimed',
    role: claim.role,
    digest: claim.digest,
    until: new Date(now + (io.windowMs ?? CONNECTOR_SEND_NONCE_WINDOW_SECONDS * 1000)).toISOString(),
  };
  if (!(await state.swap(keyOf(claim.nonce), undefined, value))) {
    throw new Error('a send nonce could not be claimed: the value is on record already; nothing was sent');
  }
}

/**
 * The script's door asking, through the egress worker, with the dispatch's own connection: consume the
 * nonce, one compare and swap from `claimed` to `spent`. Refused unless it is claimed on this connection,
 * for this role and body, inside its window. Of two consumes racing, one wins.
 */
export async function consumeConnectorNonce(
  state: FirstPartyConnectionState,
  rawAsk: unknown,
  io: { now?: () => number } = {},
): Promise<ConnectorSendNonceAnswer> {
  const ask = connectorSendNonceConsume.safeParse(rawAsk);
  if (!ask.success) return { ok: false, reason: 'unknown' };
  const key = keyOf(ask.data.nonce);
  const held = await state.get(key);
  const current = record.safeParse(held);
  if (!current.success) return { ok: false, reason: 'unknown' };
  if (current.data.status === 'spent') return { ok: false, reason: 'spent' };
  if (Date.parse(current.data.until) <= (io.now ?? Date.now)()) return { ok: false, reason: 'expired' };
  if (current.data.role !== ask.data.role || current.data.digest !== ask.data.digest) return { ok: false, reason: 'mismatch' };
  if (!(await state.swap(key, held, { ...current.data, status: 'spent' }))) return { ok: false, reason: 'spent' };
  return { ok: true };
}

/**
 * The call has answered (or failed, or thrown): a nonce still claimed is spent now, so a consume that
 * arrives afterwards, a replay that the call itself never consumed included, is refused. Kept until its
 * window has passed, as a consumed one is. A close that loses its swap lost it to a consume, which spent it.
 */
export async function closeConnectorNonce(state: FirstPartyConnectionState, nonce: string): Promise<void> {
  const key = keyOf(nonce);
  const held = await state.get(key);
  const current = record.safeParse(held);
  if (!current.success || current.data.status === 'spent') return;
  await state.swap(key, held, { ...current.data, status: 'spent' });
}

/** Remove the nonce records of this connection whose window has passed. */
export async function purgeConnectorNonces(state: FirstPartyConnectionState, now: number): Promise<void> {
  for (const row of await state.list(CONNECTOR_SEND_NONCE_PREFIX)) {
    if (row.value === null || row.value === undefined) continue;
    const parsed = record.safeParse(row.value);
    // A row under the reserved prefix that is not a record is the platform's too, and is let go.
    if (!parsed.success || Date.parse(parsed.data.until) <= now) await state.swap(row.key, row.value, null);
  }
}
