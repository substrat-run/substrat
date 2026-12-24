import type { GatedCallerAnswer } from '@substrat-run/adapter-cloudflare';

/**
 * D-91 (broker RFC §6.4, §8.1): the directory's word on the caller a platform exit named on a call through
 * the egress gate, for the fence. Asked over the egress worker's existing `PEER_CALLS` binding
 * (`PeerCalls.gatedCaller`), so egress needs no new binding, and a router from before has no such method:
 * the fence then refuses the call.
 *
 * The router decides nothing here. It checks the ask is three names and hands it to the directory
 * (`ControlPlaneDO.gatedCaller`), which answers from the scope's row: that tenant's, that app's, active,
 * and whether it is the install. An ask that is not three names is `unknown`, and the directory is not asked.
 */

interface GatedCallerReader {
  gatedCaller(tenantId: string, scopeId: string, app: string): GatedCallerAnswer | Promise<GatedCallerAnswer>;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;

const UNKNOWN: GatedCallerAnswer = { state: 'unknown', primary: false };

export async function handleGatedCaller(controlPlane: DurableObjectNamespace, ask: unknown): Promise<GatedCallerAnswer> {
  if (typeof ask !== 'object' || ask === null) return UNKNOWN;
  const { tenantId, scopeId, app } = ask as Record<string, unknown>;
  if (typeof tenantId !== 'string' || typeof scopeId !== 'string' || typeof app !== 'string') return UNKNOWN;
  if (!NAME.test(tenantId) || !NAME.test(scopeId) || !NAME.test(app)) return UNKNOWN;
  // Per call, never held: a stub belongs to the request that created it.
  const cp = controlPlane.get(controlPlane.idFromName('control-plane')) as unknown as GatedCallerReader;
  const answer = await cp.gatedCaller(tenantId, scopeId, app);
  // Only the two fields, and only well-formed: anything else is no answer.
  if (answer?.state === 'ok' && typeof answer.primary === 'boolean') return { state: 'ok', primary: answer.primary };
  if (answer?.state === 'inactive') return { state: 'inactive', primary: false };
  return UNKNOWN;
}
