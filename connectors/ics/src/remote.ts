import { CONNECTOR_PROBE_PATH, connectorScriptCallRequest, type ConnectionUseOutcomeWire, type ConnectorCallResponse } from '@substrat-run/contracts';
import { credentialBoundFetch, settleConnectionUse, type CredentialBoundFetchOptions, type FetchLike } from '@substrat-run/kernel';
import { runIcsCall } from './call.js';
import { icsCredentialHosts } from './credential-hosts.js';
import { withoutAddress } from './feed-url.js';
import { ICS_PROVIDER } from './index.js';

/**
 * The iCal connector as a script's door (D-73, docs/rfc/connector-scripts.md): what
 * `script.ts` serves, over {@link runIcsCall}, the same call both placements run.
 *
 * The script serves the two probes and nothing else. A sweep is handed a scope door and the
 * connection's state beside the call, which no call carries over a hop yet, so it stays in the
 * control plane's process; it is refused here by name rather than answered.
 *
 * **The address is the credential.** Nothing this door answers or logs carries it: a failure's
 * words are cleaned of every spelling of it ({@link withoutAddress}), the uses it reports are
 * cleaned the same way, a malformed call is named by where it failed and never by its values, and a
 * refusal's log line names the host and the method, never the path.
 */

/**
 * The roles this connector's own script serves (D-73: where a connector runs is a registration
 * fact). The control plane's registration reads this to know which calls it may place on the script;
 * `REMOTE_CONNECTORS` only selects it. A role not listed runs in process whatever is switched on.
 */
export const ICS_SCRIPT_ROLES = ['probe', 'probe-candidate'] as const;

/**
 * What this version declares (contracts' `connectorScriptDescription`): it enforces a binding a probe carries.
 * A function, since `index.ts` re-exports this module and the provider's name is read from it.
 */
const description = () => ({ provider: ICS_PROVIDER, credentialBinding: true }) as const;

/**
 * The path a connector script answers what its version declares on: contracts' `CONNECTOR_DESCRIBE_PATH`,
 * spelled here as Bolagsverket's script does. `test/remote.test.ts` holds the two equal.
 */
const DESCRIBE_PATH = '/internal/connector-describe';

const ERROR_MAX = 600;
const SERVED: readonly string[] = ICS_SCRIPT_ROLES;

/** What the script answers: the contract's response, what it declares, or a refusal of the call itself. */
export type IcsScriptAnswer =
  | { status: 200; body: ConnectorCallResponse }
  | { status: 200; body: ReturnType<typeof description> }
  | { status: 400 | 404 | 405; body: { error: string } };

const secretUrlOf = (body: unknown): string | undefined => {
  const b = body as { secret?: { url?: unknown }; connection?: { secret?: { url?: unknown } } } | null;
  const url = b?.secret?.url ?? b?.connection?.secret?.url;
  return typeof url === 'string' ? url : undefined;
};

/**
 * Serve one request. A call the contract does not admit (malformed, another provider, a role this
 * script does not serve, any other path or method) is a 400, 404 or 405 the platform reports as its
 * own failure, never as the tenant's address being refused. A call that ran answers 200, whatever it
 * found: a probe's verdict is its result.
 */
export async function serveIcsCall(path: string, method: string, body: unknown, fetch: FetchLike): Promise<IcsScriptAnswer> {
  if (path === DESCRIBE_PATH) return method === 'GET' ? { status: 200, body: description() } : { status: 405, body: { error: 'what a connector script declares is a GET' } };
  if (path !== CONNECTOR_PROBE_PATH) return { status: 404, body: { error: `this connector script serves ${CONNECTOR_PROBE_PATH} only` } };
  if (method !== 'POST') return { status: 405, body: { error: 'a connector call is a POST' } };
  const address = secretUrlOf(body);
  const role = body !== null && typeof body === 'object' ? (body as { role?: unknown }).role : undefined;
  if (typeof role !== 'string' || !SERVED.includes(role)) {
    return { status: 400, body: { error: withoutAddress(`${typeof role === 'string' ? role : 'that role'} is not served by this connector script; it serves ${SERVED.join(', ')}`, address).slice(0, ERROR_MAX) } };
  }
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Where, never the values: a call carries the address.
    return { status: 400, body: { error: withoutAddress(`not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.code ?? ''}`.trim(), address).slice(0, ERROR_MAX) } };
  }
  const req = parsed.data;
  if (req.provider !== ICS_PROVIDER) return { status: 400, body: { error: withoutAddress(`this connector serves ${ICS_PROVIDER}, not ${req.provider}`, address) } };
  const uses: ConnectionUseOutcomeWire[] = [];
  const outbound = scriptCredentialFetch(fetch, req.role === 'probe-candidate' ? { id: null, secret: req.secret } : { id: req.role === 'probe' ? req.connection.id : null, secret: 'connection' in req ? req.connection.secret : {} }, (body as { credentialBinding?: CredentialBoundFetchOptions['bindings'] } | null)?.credentialBinding, address);
  // Every request the provider is sent is a use, whether it was answered, refused by the binding or failed.
  const recording: FetchLike = async (input, init) => {
    const started = Date.now();
    const record = (settled: Parameters<typeof settleConnectionUse>[2]) => {
      const use = settleConnectionUse(ICS_PROVIDER, Math.max(0, Date.now() - started), settled);
      const clean = use.ok ? use : { ...use, error: withoutAddress(use.error, address).slice(0, ERROR_MAX) };
      if (uses.length < 16) uses.push(clean);
    };
    try {
      const response = await outbound(input, init);
      record({ response });
      return response;
    } catch (error) {
      record({ error });
      throw error;
    }
  };
  try {
    const answer = await runIcsCall(body, { fetch: recording });
    return { status: 200, body: { ...answer, uses } };
  } catch (e) {
    return { status: 400, body: { error: withoutAddress(e instanceof Error ? e.message : String(e), address).slice(0, ERROR_MAX) } };
  }
}

/**
 * D-81 on the script's door: the call's fetch, held beside the address the call carries, ENFORCING on
 * every call. The binding is the one the call carries (`credentialBinding`, B16), which the control
 * plane sends wherever it places a probe here; a call carrying none is held to where this connector
 * declares the address may go ({@link icsCredentialHosts}). A request carrying the address anywhere
 * the binding does not admit is refused before it is sent, and a redirect is judged hop by hop. One
 * `credential-binding` line per refusal, in the shape the control plane writes: provider, connection,
 * field, host, method, hop; never the value or the path.
 */
function scriptCredentialFetch(
  fetch: FetchLike,
  of: { id: string | null; secret: Readonly<Record<string, string>> },
  carried: CredentialBoundFetchOptions['bindings'] | undefined,
  address: string | undefined,
): FetchLike {
  let bindings: CredentialBoundFetchOptions['bindings'];
  try {
    // The connector's own declaration is structural, so this package's contracts floor does not move.
    bindings = carried ?? (icsCredentialHosts(of.secret) as unknown as CredentialBoundFetchOptions['bindings']);
  } catch (e) {
    console.warn(JSON.stringify({ connector: 'credential-binding', provider: ICS_PROVIDER, connectionId: of.id, outcome: 'unreadable-refused', error: withoutAddress(e instanceof Error ? e.message : String(e), address).slice(0, ERROR_MAX) }));
    return async () => {
      throw new Error(`${ICS_PROVIDER}: the hosts this address may be sent to could not be read, so nothing is sent with it (D-81)`);
    };
  }
  return credentialBoundFetch(fetch, {
    provider: ICS_PROVIDER,
    secret: of.secret,
    bindings,
    enforce: true,
    onViolation: (v) =>
      console.warn(JSON.stringify({ connector: 'credential-binding', provider: v.provider, connectionId: of.id, field: v.field, host: v.host, method: v.method, hop: v.hop, outcome: 'refused', admits: v.binding.hosts })),
  });
}
