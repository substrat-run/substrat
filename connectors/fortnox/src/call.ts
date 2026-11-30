import { connectorScriptCallRequest, type ConnectorCallResponse, type ConnectorScriptCallRequest } from '@substrat-run/contracts';
import { ConnectorRefusal, isConnectorRefusal, type FetchLike } from '@substrat-run/kernel';
import { fortnoxConsentWrite } from './consent.js';
import { probeFortnoxConnection, probeFortnoxSecret, type FortnoxPassOptions } from './index.js';

/**
 * Fortnox over the one call contract (D-73: `connectorScriptCallRequest` → `connectorCallResponse`,
 * #3377), for the roles the control plane calls it through: `probe-candidate` and `probe`. A probe
 * is handed the credential and a `fetch`; for a stored connection the platform opens the company the
 * row is keyed on (#2316) and the scope that owns it (#3410), and records each call made through
 * that `fetch` as a use of the connection.
 *
 * A stored connection's probe answers one write of the connection's state when Fortnox named the
 * consent's scopes: what the consent covers, which a console reads back as "needs re-consent"
 * (#2422). The platform writes it once the probe answered.
 *
 * Fortnox has no dispatch: nothing in a scope asks it for anything. Its bindings, its sweep and a
 * poll of one scope are no role of the contract — a sweep lands page by page, reads what each
 * landing asks for, writes back through the vertical's operations and uploads invoice files, none
 * of which a hop carries — so each is handed one connection's door in process instead.
 *
 * The server is this package's own rather than the kernel's, because a connector compiles against
 * the oldest kernel its peer range admits (`lint:peer-floor`), and that kernel has none.
 */

/** Each provider call of a probe is bounded by this: a person is waiting on the form. */
export const FORTNOX_PROBE_TIMEOUT_MS = 15_000;
/** Each provider call of a sweep or a poll is bounded by this, the drain's. */
export const FORTNOX_SWEEP_TIMEOUT_MS = 30_000;

export interface FortnoxCallDeps {
  /** The fetch Fortnox is called through; for a stored connection, the platform records each call made through it. */
  fetch: FetchLike;
  /** The configuration for a call that carries none: host overrides and the consent the deployment asks for. */
  options?: Omit<FortnoxPassOptions, 'sleep' | 'rateWindow'>;
  /** Throw what the connector threw instead of answering `ok: false`. */
  rethrow?: boolean;
}

const ERROR_MAX = 600;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';

/**
 * A call's `config`, read: `apiBase` and `oauthBase` override the provider hosts, and `consentScopes`
 * (comma or space separated) is the set a consent is held to. Anything else is refused.
 */
export function fortnoxCallOptionsOf(config: Record<string, string> | undefined): NonNullable<FortnoxCallDeps['options']> {
  const { apiBase, oauthBase, consentScopes, ...rest } = config ?? {};
  const unknown = Object.keys(rest);
  if (unknown.length > 0) throw new Error(`unknown Fortnox configuration: ${unknown.join(', ')}`);
  const scopes = (consentScopes ?? '').split(/[\s,]+/).filter(Boolean);
  return {
    ...(apiBase ? { apiBase } : {}),
    ...(oauthBase ? { oauthBase } : {}),
    ...(scopes.length > 0 ? { consentScopes: scopes } : {}),
  };
}

/**
 * Serve one call. A call the contract does not admit (malformed, another provider, a role this
 * connector does not serve) throws: the platform reports it as its own failure, never as the
 * tenant's credential being refused. A probe that ran answers its verdict.
 */
export async function runFortnoxCall(body: unknown, deps: FortnoxCallDeps): Promise<ConnectorCallResponse> {
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Where, never the values: a call carries a credential.
    throw new Error(`not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim());
  }
  const req = parsed.data;
  if (req.provider !== 'fortnox') throw new Error(`this connector serves fortnox, not ${req.provider}`);
  const served = ['probe-candidate', 'probe'];
  if (!served.includes(req.role)) throw new Error(`${req.role} is not served by this connector; it serves ${served.join(', ')}`);
  const options = 'config' in req && req.config !== undefined ? { ...deps.options, ...fortnoxCallOptionsOf(req.config) } : (deps.options ?? {});

  try {
    return await runRole(req, options, deps);
  } catch (e) {
    if (deps.rethrow) throw e;
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses: [] };
  }
}

async function runRole(req: ConnectorScriptCallRequest, options: NonNullable<FortnoxCallDeps['options']>, deps: FortnoxCallDeps): Promise<ConnectorCallResponse> {
  // Every call a probe makes goes through the platform's `fetch`, which records it, so none is answered again.
  if (req.role === 'probe-candidate') {
    const result = await probeFortnoxSecret(req.secret, { ...options, fetch: deps.fetch, timeoutMs: FORTNOX_PROBE_TIMEOUT_MS });
    // No connection exists yet, so there is nothing to record the consent against.
    return { ok: true, result, state: [], uses: [] };
  }
  if (req.role === 'probe') {
    const result = await probeFortnoxConnection({ secret: req.connection.secret, fetch: deps.fetch }, options);
    // A probe a person asked for is a fresh check, so it always rewrites what the console reads.
    return { ok: true, result, state: result.consent ? [fortnoxConsentWrite(result.consent)] : [], uses: [] };
  }
  throw new ConnectorRefusal(`${req.role} is not served by the Fortnox connector`);
}
