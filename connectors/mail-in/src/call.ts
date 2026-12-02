import { MAIL_IN_PROVIDER, connectorScriptCallRequest, type ConnectorCallResponse } from '@substrat-run/contracts';
import type { ConnectionContext } from '@substrat-run/kernel';
import { probeMailInConnection, probeMailInSecret } from './probe.js';

/**
 * Mail-in over the one call contract (D-73: `connectorScriptCallRequest` → `connectorCallResponse`,
 * #3377), for the roles the control plane calls it through: `probe-candidate` and `probe`.
 *
 * Mail-in calls no provider, so a call carries no configuration and its answer reports no use. A
 * candidate is always refused: an address is minted by the platform, never pasted. A stored
 * address's probe answers what the platform knows of it, read from the address's own state, which
 * is handed beside the call as it stands, in process only: an address keeps a dedupe record of every
 * message it delivered for 30 days, which outgrows what a call carries in its `state`. A probe writes
 * none.
 *
 * An address's life (request, rotate, revoke), its SMTP-time accept and its delivery are no role of
 * the contract, and stay handed one address's connection or one tenant's addresses.
 */

/** What a call answers: the contract's response, or a refusal of the call itself. */
export type MailInCallAnswer = { status: 200; body: ConnectorCallResponse } | { status: 400; body: { error: string } };

export interface MailInCallIo {
  /** The probed address's state, read as the call runs. In process only, and only a `probe` reads it. */
  state?: ConnectionContext['state'];
}

/**
 * Serve one call. A call the contract does not admit, a role mail-in does not serve, or a `probe`
 * handed no state is a 400 the platform reports as its own failure. A state read that fails throws,
 * as the platform's fault rather than a verdict on the address.
 */
export async function runMailInCall(body: unknown, io: MailInCallIo = {}): Promise<MailInCallAnswer> {
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { status: 400, body: { error: `not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim() } };
  }
  const req = parsed.data;
  if (req.provider !== MAIL_IN_PROVIDER) return { status: 400, body: { error: `this connector serves ${MAIL_IN_PROVIDER}, not ${req.provider}` } };
  if (req.role === 'probe-candidate') return { status: 200, body: { ok: true, result: await probeMailInSecret(), state: [], uses: [] } };
  if (req.role !== 'probe') {
    return { status: 400, body: { error: `${req.role} is not served by the ${MAIL_IN_PROVIDER} connector over the contract; it serves probe, probe-candidate` } };
  }
  if (!io.state) return { status: 400, body: { error: `a ${MAIL_IN_PROVIDER} probe reads the address's state in process, and this call was handed none` } };
  return { status: 200, body: { ok: true, result: await probeMailInConnection(io.state), state: [], uses: [] } };
}
