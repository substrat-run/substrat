import {
  CONNECTOR_CALL_PATH,
  CONNECTOR_PROBE_PATH,
  CONNECTOR_LANDING_INVOKE_MAX_BYTES,
  ConnectorLandingFailed,
  connectorLandingDoor,
  connectorLandingDoorClient,
  connectorScriptCallRequest,
  mintConnectorCallNonce,
  type ConnectionUseOutcomeWire,
  type ConnectorCallResponse,
} from '@substrat-run/contracts';
import { credentialBoundFetch, settleConnectionUse, type CredentialBoundFetchOptions, type FetchLike } from '@substrat-run/kernel';
import { runIcsCall, icsCallOptionsOf } from './call.js';
import { icsCredentialHosts } from './credential-hosts.js';
import { icsFeedUrl, withoutAddress } from './feed-url.js';
import { ICS_PROVIDER, ICS_SEEN_BUCKETS } from './index.js';

/**
 * The iCal connector as a script's door (D-73, docs/rfc/connector-scripts.md): what
 * `script.ts` serves, over {@link runIcsCall}, the same call both placements run.
 *
 * The script serves the two probes and one scope's sweep. A sweep lands through the door the control plane
 * opened for the call (§5.1, signed by the router), and keeps what it knows of the scope in the state the
 * call carries in and the writes it answers: nothing outlives the call here. A sweep without that door is
 * refused, never answered, so a call that reaches this script some other way lands nothing.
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
export const ICS_SCRIPT_ROLES = ['probe', 'probe-candidate', 'sweep'] as const;

/**
 * How the control plane runs this connector's sweep on its script: a call lands at most 50 changes, and the
 * pass repeats the call while there is more. A call carries the scope's `sync` row and its fingerprint rows
 * (`seen:0` to `seen:{@link ICS_SEEN_BUCKETS}`−1), whole: nothing else of the scope's state is read. The key is
 * spelled out: this module is evaluated before `index.ts` has defined `ICS_SYNC_STATE` (they import each other),
 * and `test/remote.test.ts` holds the two equal.
 */
export const ICS_SCRIPT_SWEEP = { chunk: 50, chunkBytes: 256 * 1024, state: { keys: ['sync'], prefixes: ['seen:'] } } as const;

/**
 * What this version declares (contracts' `connectorScriptDescription`): it enforces a binding a probe carries.
 * A function, since `index.ts` re-exports this module and the provider's name is read from it.
 */
const description = () => ({ provider: ICS_PROVIDER, credentialBinding: true, sweepDoor: true }) as const;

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
  if (path !== CONNECTOR_PROBE_PATH && path !== CONNECTOR_CALL_PATH) return { status: 404, body: { error: `this connector script serves ${CONNECTOR_PROBE_PATH} and ${CONNECTOR_CALL_PATH} only` } };
  if (method !== 'POST') return { status: 405, body: { error: 'a connector call is a POST' } };
  const address = secretUrlOf(body);
  const role = body !== null && typeof body === 'object' ? (body as { role?: unknown }).role : undefined;
  if (typeof role !== 'string' || !SERVED.includes(role)) {
    return { status: 400, body: { error: withoutAddress(`${typeof role === 'string' ? role : 'that role'} is not served by this connector script; it serves ${SERVED.join(', ')}`, address).slice(0, ERROR_MAX) } };
  }
  // The router dispatches a scoped call on the call path and a connection-level one on the probe path.
  if ((role === 'sweep') !== (path === CONNECTOR_CALL_PATH)) return { status: 404, body: { error: `a ${role} is not served at ${path}` } };
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Where, never the values: a call carries the address.
    return { status: 400, body: { error: withoutAddress(`not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.code ?? ''}`.trim(), address).slice(0, ERROR_MAX) } };
  }
  const req = parsed.data;
  if (req.provider !== ICS_PROVIDER) return { status: 400, body: { error: withoutAddress(`this connector serves ${ICS_PROVIDER}, not ${req.provider}`, address) } };
  const uses: ConnectionUseOutcomeWire[] = [];
  // A calendar that moved to another host: the host the request was sent on to, once the egress or the credential's
  // binding refused it. Host only, never the address or a path; the platform judges it and calls again with it admitted.
  let feedHost: string | undefined;
  try {
    feedHost = address === undefined ? undefined : icsFeedUrl(address).host;
  } catch {
    feedHost = undefined;
  }
  let hop: string | undefined;
  let last: string | undefined;
  const hopOf = (url: string | undefined): string | undefined => {
    if (url === undefined || feedHost === undefined) return undefined;
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
      return parsed.protocol === 'https:' && /^[a-z0-9.-]{1,253}$/.test(host) && host !== feedHost ? host : undefined;
    } catch {
      return undefined;
    }
  };
  const traced: FetchLike = (input, init) => {
    last = input;
    return fetch(input, init);
  };
  const outbound = scriptCredentialFetch(traced, req.role === 'probe-candidate' ? { id: null, secret: req.secret } : { id: 'connection' in req ? req.connection.id : null, secret: 'connection' in req ? req.connection.secret : {} }, (body as { credentialBinding?: CredentialBoundFetchOptions['bindings'] } | null)?.credentialBinding, address, (refused) => {
    const host = refused.toLowerCase().replace(/\.+$/, '');
    if (hop === undefined && feedHost !== undefined && host !== feedHost && /^[a-z0-9.-]{1,253}$/.test(host)) hop = host;
  });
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
      // The egress stopped a hop to another host: that is where the calendar moved, not a use of the connection.
      const moved = response.status === 403 && response.headers?.get('x-substrat-egress') === 'refused' ? hopOf(last) : undefined;
      if (moved !== undefined) {
        if (hop === undefined) hop = moved;
        return response;
      }
      record({ response });
      return response;
    } catch (error) {
      // The credential's binding refused a hop that carried the address: likewise where it moved.
      if (hop === undefined) record({ error });
      throw error;
    }
  };
  // What a call that stopped at a moved calendar answers: no verdict, no use, nothing but the host.
  const movedAnswer = (): IcsScriptAnswer => ({
    status: 200,
    body: { ok: false, refused: false, error: 'the calendar sent the request on to another host, which is not reached from here; the address itself is not refused', status: 403, hop: { host: hop }, uses: [] } as never,
  });
  try {
    if (req.role === 'sweep') {
      // Read structurally: the field is newer than this package's contracts floor, which holds the door's shape.
      const carried = connectorLandingDoor.safeParse((req as { door?: unknown }).door);
      const door = carried.success ? carried.data : undefined;
      if (door === undefined) return { status: 400, body: { error: 'a sweep to this connector script carries the door the platform opened for it (door)' } };
      const kept = carriedState(req.state);
      const landing = connectorLandingDoorClient(fetch as never, { door, record: req.binding.scopeId }, mintConnectorCallNonce);
      const answer = await runIcsCall(body, {
        fetch: recording,
        options: { reportVersion: true, ...('config' in req && req.config !== undefined ? icsCallOptionsOf(req.config) : {}) },
        scope: async () => {
          const scope = await landing.scope();
          return {
            invoke: async (operation, input) => {
              if (new TextEncoder().encode(JSON.stringify(input ?? null)).length > ICS_LANDING_BODY_MAX) throw tooLarge();
              return scope.invoke(operation, input).catch((e: unknown) => Promise.reject(refusalOf(e)));
            },
          };
        },
        state: kept.state,
      });
      if (hop !== undefined) return movedAnswer();
      return { status: 200, body: answer.ok ? { ...answer, state: kept.writes(), uses } : { ...answer, uses } };
    }
    const answer = await runIcsCall(body, { fetch: recording });
    if (hop !== undefined) return movedAnswer();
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
  onRefusedHost?: (host: string) => void,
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
      {
        console.warn(JSON.stringify({ connector: 'credential-binding', provider: v.provider, connectionId: of.id, field: v.field, host: v.host, method: v.method, hop: v.hop, outcome: 'refused', admits: v.binding.hosts }));
        if (v.refused) onRefusedHost?.(v.host);
      },
  });
}

/** What the landing door admits of one invoke's body, less what it wraps around the input. */
const ICS_LANDING_BODY_MAX = CONNECTOR_LANDING_INVOKE_MAX_BYTES - 1024;

/** An event the door cannot carry is that event's own refusal: counted as an attempt, and the pass goes on. */
function tooLarge(): Error {
  return Object.assign(new Error(`the event is larger than the landing door admits (${Math.floor(CONNECTOR_LANDING_INVOKE_MAX_BYTES / 1024)} KiB)`), { status: 400, code: 'validation_failed' });
}

/**
 * A scope's refusal of a landing, as the in-process door throws it: an error with the status and, where the
 * scope's own code declared one, the code, which is what tells the app's refusal of a record from a failure.
 */
function refusalOf(e: unknown): unknown {
  if (!(e instanceof ConnectorLandingFailed)) return e;
  return Object.assign(new Error(e.message), { status: e.status, ...(e.code === undefined ? {} : { code: e.code }) });
}

/**
 * The state a call carried in, as the connector reads and writes it, and the writes it made by the end: each
 * key's last, a deleted key `null`. Kept in the call's memory only, so a call that dies writes nothing, and
 * the pass that made it lands what it had landed again, which a landing by the provider's id allows.
 */
function carriedState(carried: ReadonlyArray<{ key: string; value: unknown }>): {
  state: { get(key: string): Promise<unknown>; put(key: string, value: unknown): Promise<void>; list(prefix?: string): Promise<{ key: string; value: unknown }[]> };
  writes(): { key: string; value: unknown }[];
} {
  const rows = new Map<string, unknown>(carried.map((r) => [r.key, r.value]));
  const written = new Map<string, unknown>();
  return {
    state: {
      get: async (key) => rows.get(key),
      put: async (key, value) => {
        if (value === null || value === undefined) rows.delete(key);
        else rows.set(key, value);
        written.set(key, value ?? null);
      },
      list: async (prefix = '') => [...rows].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    },
    writes: () => [...written].map(([key, value]) => ({ key, value })),
  };
}
