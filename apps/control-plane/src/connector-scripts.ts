import {
  connectionId as connectionIdSchema,
  connectionProbe,
  connectorBindResult,
  connectorCallFailureOf,
  connectorCallResponse,
  CONNECTOR_SCRIPT_PREFIX,
  connectorScriptCallBody,
  connectorScriptDescription,
  connectorScriptName,
  connectorSendNonceDigest,
  CONNECTOR_LANDING_DOOR_MAX_SECONDS,
  connectorLandingVerified,
  connectorPrepareResult,
  type ConnectorLandingAnswer,
  mintConnectorCallNonce,
  type ConnectorSendNonceAnswer,
  connectorSendResult,
  instant,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  z,
  type Connection,
  type ConnectionActivity,
  type ConnectionActivitySource,
  type ConnectionProbe,
  type ConnectionUseOutcomeWire,
  type ConnectorCallLandings,
  type ConnectorCallOpened,
  type ConnectorCallResponse,
  type ConnectorCallState,
  type ConnectorCallTransportResult,
  type ConnectorPrepareCall,
  type ConnectorScriptCallRequest,
  type CredentialBindings,
  CONNECTOR_CALL_STATE_MAX_BYTES,
  CONNECTOR_CALL_STATE_MAX_KEYS,
} from '@substrat-run/contracts';
import {
  globalFetch,
  isConnectorRefusal,
  type ConnectionContext,
  type ConnectionUseOutcome,
  type ConnectorHandler,
  type FetchLike,
  type MailSendResult,
  type OpenedAttachmentStream,
  type OutboundMail,
  type ScopeHost,
  type SealedSecret,
  type ConnectionOfTenant,
} from '@substrat-run/kernel';
import {
  ConnectionRelayError,
  ConnectorCallFailed,
  claimConnectorNonce,
  closeConnectorNonce,
  connectionStateOf,
  consumeConnectorNonce,
  closeLandingDoor,
  landThroughDoor,
  openLandingDoor,
  type FirstPartyConnectionState,
  openFirstPartyConnection,
  withCarriedState,
  type CarriedStateSelection,
  type ConnectionCandidatePrepare,
  type CredentialGuard,
  type DeliveryConnection,
} from '@substrat-run/control-plane-api';
import { contractBindingOf, type PlatformBindings } from './platform-bindings.js';

/**
 * Where a first-party connector's calls run (D-73, #3377): in this process, or as its own deployed
 * script (docs/rfc/connector-scripts.md, phase 1). Either way the control plane speaks one contract
 * to it, `connectorScriptCallRequest` → `connectorCallResponse`: it opens the one connection a call
 * is for, sends its credential and the deployment's configuration in the call, and records the uses
 * the answer reports against that connection. The connector's code is handed nothing else: no
 * `ScopeHost`, no `HostAdmin`, no tenant to choose.
 *
 * In process, the connector's own server is called directly (`ConnectorScriptSpec.serve`), the
 * same function its script serves behind the router. The script is a PILOT, behind
 * `REMOTE_CONNECTORS`, test environment only: with a provider named in it, that provider's probes
 * go through the router's `ConnectorCalls.callScript` into `substrat-connector-<provider>`. A
 * dispatch is a scoped role, which phase 1 carries over no hop, so it runs in process wherever the
 * flag places the probes.
 *
 * D-81 (#3640): every provider's credential binding is enforced, so its probes are served in process,
 * through its own guard, whatever `REMOTE_CONNECTORS` says, unless (B16, owner decision 2026-12-08) it is
 * placed on its script, the deployed script declares that it enforces a binding carried in the call,
 * and the call carries one ({@link placedProbes}). No other call of it reaches a script.
 */

/** The router's `ConnectorCalls` entrypoint, the half of it this module calls. */
export interface ConnectorScriptCallsBinding {
  /** `attachments`: a call's bytes beside it, one stream per attachment it declares (a dispatch's opened ones, a send's). */
  callScript?(target: unknown, request: unknown, context?: unknown, attachments?: readonly ReadableStream<Uint8Array>[]): Promise<ConnectorCallTransportResult>;
  /** B16: what a deployed script's version declares (`connectorScriptDescription`). A router that predates it has none. */
  describeScript?(target: unknown): Promise<ConnectorCallTransportResult>;
}

export interface ConnectorScriptEnv {
  /**
   * Providers whose calls go to their own script, comma-separated (`bolagsverket`). Unset or empty
   * runs every connector in-process. It selects a placement the registration declares and never adds
   * one: a provider whose spec declares no script ({@link ConnectorScriptSpec.script}), and a role its
   * script does not serve, run in-process whatever it says.
   */
  REMOTE_CONNECTORS?: string;
  /**
   * #3377 (D-73's state half): providers whose calls carry the connector state they need in the call and
   * answer their writes, which this process applies, instead of being handed the state live,
   * comma-separated (`scrive`, `stripe`: Stripe's sweep answers its writes as compare-and-swaps). Still in
   * this process either way: it is the state a hop would carry, not the hop. Unset, which it is in
   * production, every call is handed its state live, as before; TEST sets `scrive`. A provider whose
   * calls name no rows to carry is ignored.
   */
  CONNECTOR_STATE_IN_CALL?: string;
  /**
   * #3377 (D-73's delivery half): providers whose dispatch carries what this process opened for it (its
   * sealed cells, its attachments declared and their bytes beside the call) instead of being handed the
   * delivery's doors, comma-separated (`scrive`). Only where the provider is in `CONNECTOR_STATE_IN_CALL`
   * too; otherwise the doors are handed as before. Unset in production; TEST sets `scrive`.
   */
  CONNECTOR_DELIVERY_IN_CALL?: string;
  /**
   * #3377 (D-73's checkout half): providers whose checkout, opened inside a vertical's request, is one
   * call of the contract's `checkout` role, carrying the credential, the scope and the vertical's ask,
   * with the live state and the scope's door beside it, rather than handed the connection's door,
   * comma-separated (`stripe`). Still in this process either way. Unset in every environment.
   */
  CONNECTOR_CHECKOUT_CALL?: string;
  /**
   * #3377 (D-73's landing half): providers whose `reconcile` is handed no door into its scope and answers
   * what it lands (`land`, with the rows it was decided against, `holds`), which this process lands in the
   * call's one scope, as the connection, once those rows still hold, before applying its writes,
   * comma-separated (`stripe`). Only where the provider is in `CONNECTOR_STATE_IN_CALL` too; otherwise the
   * scope's door is handed as before. Unset in every environment.
   */
  CONNECTOR_LANDING_IN_ANSWER?: string;
  /**
   * D-73's Bolagsverket pilot (TEST only; set in no environment): providers whose lookup (`dispatch`) goes to
   * their own script, comma-separated (`bolagsverket`). Only where the registration declares a script serving
   * `dispatch` and `REMOTE_CONNECTORS` names the provider too, so the probes' placement never moves a lookup.
   * The script is handed no door: it answers what it lands, and this process lands it through the binding's
   * operation, as the connection, then raises a failure the answer carries. A script that cannot serve it
   * (not deployed, deployed before the lookup) fails the delivery visibly, never falls back to this process.
   * Unset, every lookup runs here, as before.
   */
  CONNECTOR_DISPATCH_HOP?: string;
  /**
   * D-73's Bolagsverket pilot (TEST only; set in no environment): providers whose lookup runs BOTH in this
   * process and on its script, in a random order, each timed, with one `connector-hop-timing` line per
   * delivery (durations, outcome, landing count; never the event, the credential or the answer). One side
   * lands: the script under `CONNECTOR_DISPATCH_HOP`, this process otherwise. Both sides call the provider,
   * so a delivery makes two lookups and both are recorded as uses. A script that is missing or older is a
   * named outcome in the line, never replaced by this process's sample.
   */
  CONNECTOR_HOP_TIMING?: string;
  CONNECTOR_CALLS?: ConnectorScriptCallsBinding;
}

const listed = (value: string | undefined, provider: string): boolean =>
  (value ?? '').split(',').map((p) => p.trim()).includes(provider);

/**
 * Whether `spec` declares a script placement for `role` (D-73: where a connector runs is a registration
 * fact). Without one, nothing in this environment can send the call there.
 */
export function hasScriptFor(spec: Pick<ConnectorScriptSpec, 'script'>, role: ConnectorScriptRole): boolean {
  return spec.script?.roles.includes(role) ?? false;
}

/**
 * Whether `spec`'s `role` calls go to its script in this environment: the registration declares a script
 * serving the role, and `REMOTE_CONNECTORS` selects it.
 */
export function runsAsScript(env: ConnectorScriptEnv, spec: Pick<ConnectorScriptSpec, 'provider' | 'script'>, role: ConnectorScriptRole): boolean {
  return hasScriptFor(spec, role) && listed(env.REMOTE_CONNECTORS, spec.provider);
}

/** Whether `provider`'s calls carry their connector state in the call in this environment (`CONNECTOR_STATE_IN_CALL`). */
export function carriesState(env: ConnectorScriptEnv, provider: string): boolean {
  return listed(env.CONNECTOR_STATE_IN_CALL, provider);
}

/**
 * Whether `provider`'s dispatch carries what the platform opened for it (its sealed cells and attachment
 * bytes) in the call in this environment (`CONNECTOR_DELIVERY_IN_CALL`), rather than handing the
 * delivery's doors beside it.
 */
export function opensDelivery(env: ConnectorScriptEnv, provider: string): boolean {
  return listed(env.CONNECTOR_DELIVERY_IN_CALL, provider);
}

/** Whether `provider`'s checkout is a call of the contract's `checkout` role in this environment (`CONNECTOR_CHECKOUT_CALL`). */
export function checksOutByCall(env: ConnectorScriptEnv, provider: string): boolean {
  return listed(env.CONNECTOR_CHECKOUT_CALL, provider);
}

/**
 * Whether `provider`'s `reconcile` answers what it lands in this environment, for the platform to land
 * (`CONNECTOR_LANDING_IN_ANSWER`): only where its calls carry their state too (`CONNECTOR_STATE_IN_CALL`).
 */
export function landsByAnswer(env: ConnectorScriptEnv, provider: string): boolean {
  return carriesState(env, provider) && listed(env.CONNECTOR_LANDING_IN_ANSWER, provider);
}

/** The two probes, as a registration hands them over. */
export interface ConnectorProbes {
  probe(host: ScopeHost, connection: Connection): Promise<ConnectionProbe>;
  probeCandidate(secret: Record<string, string>): Promise<ConnectionProbe>;
}

/** The scope a scoped call lands in, opened as the connection (`host.getConnectorScope`). */
export type ConnectorScopeDoor = (connectionId: string, scopeId: string) => Promise<{ invoke(operation: string, input?: unknown): Promise<unknown> }>;

/** What a call served in this process is handed beside the request. */
export interface InProcessCall {
  /** The fetch the provider is called through. */
  fetch: FetchLike;
  /** The door a scoped role lands through. Absent, a scoped role is refused. */
  scope?: ConnectorScopeDoor;
  /**
   * Throw what the connector threw instead of answering `ok: false`. The drain decides a dispatch's
   * terminality and who refused (#841) from the thrown error's status and code, so an in-process
   * caller that must behave as before asks for the throw. Since #3377 a failed answer may carry
   * those facts itself (`status`, `origin`, `code`), and a connector that answers them (Bolagsverket)
   * ignores this: its `ok: false` is rethrown as a {@link ConnectorCallFailed}, which the drain reads
   * as it read the throw.
   */
  rethrow?: boolean;
  /**
   * #3377 (Scrive): the call's connection state, read and written as the call runs, for a connector
   * whose ledger a call re-reads after it writes. In process only: a hop carries state as a
   * snapshot in and writes out, so a connector handed this writes through it and answers none. A
   * call that carries its state ({@link ConnectorScriptSpec.carriedState}) is handed none.
   */
  state?: ConnectionContext['state'];
  /**
   * #3377 (Scrive): a dispatch's own doors, from the drain's opened connection: a cell the scope
   * sealed to this connection, opened by its key, and the delivered entity's attachments as a
   * stream. In process only: neither the key nor the stream crosses a hop.
   */
  delivery?: Pick<DeliveryConnection, 'unseal' | 'openAttachmentStream'>;
  /**
   * #3377 (Scrive): the bytes of each attachment a dispatch's call declares opened (`opened.attachments`),
   * in the order declared, beside the call and never inside it. A call that carries what was opened is
   * handed no {@link delivery}.
   */
  attachments?: readonly OpenedAttachmentStream['body']['stream'][];
  /**
   * #3377 (Microsoft 365's bind): record each use against the call's connection as it settles. In
   * process only, for a call that may throw (`rethrow`): its answer, and the uses it carries, never
   * arrives, and a connector handed this records through it and answers none.
   */
  recordUse?: (use: ConnectionUseOutcome) => Promise<void>;
  /**
   * #3377 (Microsoft 365's send): a `send` call's attachments as bytes, in the order its message names
   * them. In process only: the relay read them as the sending connection, and no hop carries them.
   */
  mail?: { attachments: readonly Uint8Array[] };
  /**
   * §5.1: the connection's own state (not a scope's), for a sweep a connector places on its script, which keeps
   * the call's landing door there. In process it is never read.
   */
  connectionState?: FirstPartyConnectionState;
}

/**
 * The roles a call may be placed on a connector's own script for: the connection-level ones the router
 * sends a script (docs/rfc/connector-scripts.md: the probes in phase 1; a whole connection's sweep in
 * phase 2, Planima's, whose answer this process lands), a send and a reconcile (§5), and a lookup
 * (`dispatch`, D-73's Bolagsverket pilot), which is handed no door and answers what it lands. Any other
 * scoped role needs a door into a scope, which no hop carries, so it is served in this process.
 */
export type ConnectorScriptRole = 'probe' | 'probe-candidate' | 'sweep-connection' | 'sweep' | 'send' | 'reconcile' | 'dispatch';

/**
 * Where a connector may run beside this process (D-73): its own script in the dispatch namespace,
 * `substrat-connector-<provider>`, serving {@link roles}. Read from the connector's own export, never
 * re-listed here, so the registration and the script cannot disagree about what the script serves.
 */
export interface ConnectorScriptPlacement {
  readonly roles: readonly ConnectorScriptRole[];
  /** What a `sweep` placed on the script is declared with. Read with the roles, from the connector's own export. */
  readonly sweep?: ConnectorScriptSweepPlacement;
}

/**
 * How a connector's sweep runs on its script (§5.1): the script lands through a door the call carries, one
 * chunk of at most {@link chunk} landings per call, and the platform repeats the call while the connector
 * says there is more. The connector declares the sizes and the state its pass keeps, never the platform.
 */
export interface ConnectorScriptSweepPlacement {
  /** Landings one call may make. Sent as the call's `landingsPerPass`, which the connector bounds a pass by. */
  readonly chunk: number;
  /** Bytes of changes one call may land besides {@link chunk}, sent as `landingBytesPerPass`. Event texts can be long. */
  readonly chunkBytes?: number;
  /** Calls one pass makes at most. 10 where the connector names none. */
  readonly maxChunks?: number;
  /** The scope state a call carries in, whole, by key, and by key prefix. */
  readonly state: { readonly keys: readonly string[]; readonly prefixes: readonly string[] };
}

/** Calls one placed sweep makes in a pass, where the connector names no other bound. */
export const CONNECTOR_SWEEP_MAX_CHUNKS = 10;
/** The hosts one call, or one pass of a sweep, may be sent on to beyond the one its credential names. */
export const CONNECTOR_HOPS_MAX = 3;

/** A connector the control plane calls over the contract, in process or as its script. */
export interface ConnectorScriptSpec {
  readonly provider: string;
  /**
   * D-73: the script placement this connector's registration declares. Absent, it runs in this process
   * only: `REMOTE_CONNECTORS` selects a declared placement and never adds one,
   * so naming a provider with no script sends nothing to a script that does not exist.
   */
  readonly script?: ConnectorScriptPlacement;
  /** The event types routed to its dispatch; another type is not handed to it. */
  readonly events?: readonly string[];
  /**
   * Serve one call in this process: the function the connector's script serves. A call it refuses
   * (malformed, a role it does not serve) throws; a call that ran answers the contract's response.
   */
  serve(request: ConnectorScriptCallRequest, io: InProcessCall): Promise<ConnectorCallResponse>;
  /** The configuration a call carries, from this environment's vars. */
  config(): Record<string, string>;
  /**
   * The hosts the script's egress admits for a call under {@link config}. A connector whose host is the
   * credential's own (the iCal address) reads it off `request`, which a call of a role it serves hands;
   * the others name theirs from the configuration and ignore it.
   */
  hosts(request?: ConnectorScriptCallRequest): string[];
  /**
   * A calendar that moved (RFC §5.1's follow-on, D-81): a script that is sent on to a host its egress does not admit
   * answers that host and nothing else. This is the platform's judgement of it: `true` admits the host for the NEXT
   * call of the same pass, in the call's egress and in the credential's binding together, at most
   * {@link CONNECTOR_HOPS_MAX} hosts, and a host already admitted never again. Absent, a connector's hop answer is
   * only a failure, as before.
   */
  readonly hops?: { admits(host: string): boolean };
  /**
   * D-81 (#3640): holds an in-process call's egress to the credential the call carries. A call to
   * the connector's script carries the credential out of this process, and is held by the script's
   * own egress instead.
   */
  readonly guard?: CredentialGuard;
  /**
   * B16 (owner decision 2026-12-08): the binding {@link guard} is built from, for an opened credential:
   * the registration's `credentialHosts` for this deployment. What an enforced probe sent to the
   * connector's script carries (`credentialBinding`), for the script to enforce. Absent, an enforced
   * provider's probes stay in this process.
   */
  readonly bindings?: (secret: Readonly<Record<string, string>>) => CredentialBindings;
  /**
   * #3377 (Microsoft 365): the prefix of the connection's state a stored connection's probe reads,
   * carried in the call's `state` as it stands when the probe starts. A probe writes none. Absent,
   * a probe carries no state.
   */
  readonly probeState?: string;
  /**
   * #3377 (Scrive): which of the connection's state a call carries, when this environment carries it in
   * the call (`CONNECTOR_STATE_IN_CALL`) rather than handing it beside the call live. The connector's
   * own code, run here before the call; control-plane-api's `withCarriedState` reads the rows, holds a
   * writing call's lease, and applies the writes it answers.
   */
  carriedState?(call: { role: string; event?: { payload: unknown }; record?: string }): CarriedStateSelection;
  /**
   * #3377 (Scrive): what the platform opens for a dispatch when this environment carries it in the call
   * (`CONNECTOR_DELIVERY_IN_CALL`): the sealed cells the connector will read and the attachments it will
   * send, named from the event and the ledger the call is handed. The connector's own code, run here
   * before the call, so a delivery that sends nothing names nothing and no cell is opened for it (D-5).
   */
  deliveryOpens?(
    event: { type: string; occurredAt: string; payload: unknown },
    ledger: Pick<ConnectionContext['state'], 'get'>,
  ): Promise<{ cells: SealedSecret[]; attachments: string[] }>;
}

/** The longest key the contract carries; a row under a longer one is left out of a probe's state. */
const STATE_KEY_MAX = 200;

/** A probe's state: the rows under the spec's prefix, as they stand, read only. */
async function probeStateOf(host: ScopeHost, spec: ConnectorScriptSpec, open: Opened['open']): Promise<{ key: string; value: unknown }[]> {
  if (!spec.probeState) return [];
  const rows = await host.admin.listConnectorState(open.id, spec.probeState, { tenantId: tenantIdSchema.parse(open.tenantId) });
  return rows.filter((r) => r.value !== null && r.key.length <= STATE_KEY_MAX).map(({ key, value }) => ({ key, value }));
}

const ERROR_MAX = 600;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const failure = (error: string, refused = false): ConnectionProbe => ({
  ok: false,
  refused,
  accountRef: null,
  accountLabel: null,
  facts: [],
  error: error.slice(0, ERROR_MAX),
});

/** One script call's answer, not yet persisted: the probe, and the uses its provider calls made. */
interface Answered {
  probe: ConnectionProbe;
  uses: ConnectionUseOutcomeWire[];
  /** The host the script says the request was sent on to, as it said it: not yet judged. */
  hop?: string;
}

/** The tenant's live connection of this provider — the row the in-process probe opens — and its credential as strings. */
async function openFor(host: ScopeHost, connection: Connection, provider: string) {
  const open = await host.admin.openConnection(tenantIdSchema.parse(connection.tenantId), connection.vertical, provider);
  if (!open) return { ok: false, refused: `no live '${provider}' connection for tenant ${connection.tenantId} / app '${connection.vertical}'` } as const;
  const secret: Record<string, string> = {};
  for (const [key, value] of Object.entries(open.secret as Record<string, unknown>)) {
    if (typeof value !== 'string') return { ok: false, refused: `the stored credential holds a non-string value under '${key}'` } as const;
    secret[key] = value;
  }
  return { ok: true, open, secret } as const;
}
type Opened = Extract<Awaited<ReturnType<typeof openFor>>, { ok: true }>;

/** The hosts a call's egress admits: the connector's own for the request, and the hosts this pass was sent on to. */
function hostsWith(spec: Pick<ConnectorScriptSpec, 'hosts'>, request: ConnectorScriptCallRequest, hopped: readonly string[]): string[] {
  return [...new Set([...spec.hosts(request), ...hopped])];
}

/** The credential's binding with the hosts this pass was sent on to admitted beside its own: the egress and the binding move together. */
function bindingsWith(bindings: CredentialBindings, hopped: readonly string[]): CredentialBindings {
  if (hopped.length === 0) return bindings;
  return Object.fromEntries(Object.entries(bindings).map(([key, binding]) => [key, { ...binding, hosts: [...new Set([...binding.hosts, ...hopped])] }])) as CredentialBindings;
}

/**
 * The host to admit for the next call, if the connector's judgement of the one a failed call named says yes: none
 * when it named none, the connector has no such judgement, the host is already admitted or the pass has been sent on
 * {@link CONNECTOR_HOPS_MAX} times. The script is trusted with nothing here: it said a host, nothing more.
 */
function hopToAdmit(spec: Pick<ConnectorScriptSpec, 'hops' | 'hosts'>, request: ConnectorScriptCallRequest, hopped: readonly string[], said: string | undefined): string | undefined {
  if (said === undefined || !spec.hops || hopped.length >= CONNECTOR_HOPS_MAX) return undefined;
  if (hostsWith(spec, request, hopped).includes(said)) return undefined;
  return spec.hops.admits(said) ? said : undefined;
}

/** The one failed use a stopped hop leaves on the connection: no host, no address, no provider text. */
const MOVED_CALENDAR_USE: ConnectionUseOutcomeWire = { ok: false, error: 'HTTP 403 from the calendar: it moved to a host that is not reached from here', durationMs: 0, status: 403 };

/**
 * A probe's call, again with the host a moved calendar was sent on to admitted, for as long as the connector's own
 * judgement admits one (at most {@link CONNECTOR_HOPS_MAX}): `make` builds the request for the hosts admitted so far,
 * each call starts from the pasted address, and the uses of every call come back together. A hop answer carries none.
 */
async function callScriptFollowing(
  env: ConnectorScriptEnv,
  spec: ConnectorScriptSpec,
  tenantId: string | null,
  first: ConnectorScriptCallRequest,
  make: (hopped: readonly string[]) => ConnectorScriptCallRequest,
): Promise<Answered> {
  const hopped: string[] = [];
  const uses: ConnectionUseOutcomeWire[] = [];
  for (let request = first; ; request = make(hopped)) {
    const answered = await callScript(env, spec, tenantId, request, hopped);
    uses.push(...answered.uses);
    const next = hopToAdmit(spec, first, hopped, answered.hop);
    if (next === undefined) {
      // A calendar that can never be read from here must not leave the connection's last use as a good one.
      if (answered.hop !== undefined) uses.push(MOVED_CALENDAR_USE);
      return { probe: answered.probe, uses };
    }
    hopped.push(next);
  }
}

/** One call into the script. Records nothing. */
async function callScript(env: ConnectorScriptEnv, spec: ConnectorScriptSpec, tenantId: string | null, request: ConnectorScriptCallRequest, hopped: readonly string[] = []): Promise<Answered> {
  const done = (probe: ConnectionProbe, uses: ConnectionUseOutcomeWire[] = []): Answered => ({ probe, uses });
  const calls = env.CONNECTOR_CALLS;
  // Called as a method on the binding, never lifted off it: an RPC stub's method is a proxy.
  if (!calls?.callScript) return done(failure(`${spec.provider} runs as a script here, and this control plane has no route to it (CONNECTOR_CALLS.callScript)`));
  let answer: ConnectorCallTransportResult;
  try {
    answer = await calls.callScript({ script: connectorScriptName(spec.provider), tenantId, hosts: hostsWith(spec, request, hopped) }, request);
  } catch (e) {
    return done(failure(`the ${spec.provider} connector script did not answer: ${message(e)}`));
  }
  // A refusal of the call itself is the platform's failure, never the tenant's credential.
  if (answer.status !== 200) {
    const detail = (answer.body as { error?: unknown } | null)?.error;
    return done(failure(`the ${spec.provider} connector script answered HTTP ${answer.status}${typeof detail === 'string' ? `: ${detail}` : ''}`));
  }
  const parsed = connectorCallResponse.safeParse(answer.body);
  if (!parsed.success) return done(failure(`the ${spec.provider} connector script answered something that is not a connector-call response`));
  const response = parsed.data;
  if (!response.ok) return { ...done(failure(response.error, response.refused), response.uses), ...(response.hop === undefined ? {} : { hop: response.hop.host }) };
  // Phase 1 carries no connector state, so a script that writes some is not one this plane runs.
  if (response.state.length > 0) return done(failure(`the ${spec.provider} connector script wrote connector state, which a probe never does`), response.uses);
  const probe = connectionProbe.safeParse(clippedForDisplay(response.result));
  return done(probe.success ? probe.data : failure(`the ${spec.provider} connector script answered a probe that does not read as one`), response.uses);
}

const clip = (value: unknown, max: number): unknown => (typeof value === 'string' && value.length > max ? value.slice(0, max) : value);

/**
 * A probe's display text, bounded to what `connectionProbe` admits, before it is parsed. In-process a
 * probe is handed on unparsed, so a provider's long `error_description` on a refusal still reads as
 * refused; through the script it is parsed, and without this the same refusal would fail the parse and
 * come back inconclusive, which a connect or a rotation does not stop on. Only text a person reads is
 * clipped: `ok` and `refused` are held strictly, and `accountRef`, an identity, is never shortened.
 */
function clippedForDisplay(result: unknown): unknown {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return result;
  const r = result as Record<string, unknown>;
  return {
    ...r,
    error: clip(r.error, ERROR_MAX),
    accountLabel: clip(r.accountLabel, 200),
    ...(Array.isArray(r.facts)
      ? {
          facts: r.facts.slice(0, 16).map((f: unknown) =>
            f !== null && typeof f === 'object' ? { ...(f as Record<string, unknown>), label: clip((f as { label?: unknown }).label, 80), value: clip((f as { value?: unknown }).value, 400) } : f,
          ),
        }
      : {}),
  };
}

/** A stored connection's probe, as the contract carries it, for an opened row. */
const probeRequest = (
  spec: ConnectorScriptSpec,
  connection: Connection,
  { open, secret }: Opened,
  state: { key: string; value: unknown }[] = [],
): ConnectorScriptCallRequest => ({
  role: 'probe',
  provider: spec.provider,
  connection: {
    id: open.id,
    tenantId: connection.tenantId,
    vertical: connection.vertical,
    provider: spec.provider,
    externalAccountRef: connection.externalAccountRef,
    expiresAt: open.expiresAt === null ? null : instant.parse(open.expiresAt),
    secret,
  },
  state,
  config: spec.config(),
});

// No connection exists yet for a candidate, so no tenant is metered and there is nothing to record against.
const candidateRequest = (spec: ConnectorScriptSpec, secret: Record<string, string>): ConnectorScriptCallRequest => ({
  role: 'probe-candidate',
  provider: spec.provider,
  secret,
  config: spec.config(),
});

/**
 * The egress an in-process call is handed, held to the credential it carries. The connector's own
 * use collector wraps it, so a refused call is answered as a failed use.
 */
function egressOf(spec: ConnectorScriptSpec, request: ConnectorScriptCallRequest): FetchLike {
  if (!spec.guard) return globalFetch;
  return request.role === 'probe-candidate'
    ? spec.guard(globalFetch, { provider: spec.provider, connectionId: null, secret: request.secret })
    : spec.guard(globalFetch, { provider: spec.provider, connectionId: request.connection.id, secret: request.connection.secret });
}

/**
 * A probe served in this process, as the registration always ran it: a probe that cannot run
 * throws (the verify route's platform fault, not a verdict), and the uses are recorded against the
 * connection the call was for.
 */
async function inProcess(spec: ConnectorScriptSpec, request: ConnectorScriptCallRequest, record: (uses: ConnectionUseOutcomeWire[]) => Promise<void>): Promise<ConnectionProbe> {
  const response = await spec.serve(request, { fetch: egressOf(spec, request), rethrow: true });
  await record(response.uses);
  if (!response.ok) throw new ConnectorCallFailed(response);
  if (response.state.length > 0) throw new Error(`the ${spec.provider} connector wrote connector state, which a probe never does`);
  return response.result as ConnectionProbe;
}

/** The probes served in this process, through {@link egressOf}: the placement with no script in it. */
function inProcessProbes(spec: ConnectorScriptSpec): ConnectorProbes {
  return {
    probe: async (host, connection) => {
      const opened = await openFor(host, connection, spec.provider);
      if (!opened.ok) throw new Error(opened.refused);
      return inProcess(spec, probeRequest(spec, connection, opened, await probeStateOf(host, spec, opened.open)), async (uses) => {
        for (const use of uses) await host.admin.recordConnectionUse(opened.open.id, use, { tenantId: tenantIdSchema.parse(connection.tenantId) });
      });
    },
    // Async, so a configuration that cannot be read (a missing provider base) rejects rather than throws.
    probeCandidate: async (secret) => inProcess(spec, candidateRequest(spec, secret), async () => {}),
  };
}

/**
 * Whether the script deployed for `spec.provider` declares that it enforces a binding carried in the
 * call (`connectorScriptDescription`, B16). Asked before every enforced probe, with no credential: a
 * script is redeployed or rolled back on its own clock, so an answer is never kept. Anything but a
 * declaration naming this provider is no: no route, a router or a script that predates the question
 * (a 404 or 405), a script not deployed, an answer that does not parse.
 */
async function scriptEnforcesCarriedBinding(env: ConnectorScriptEnv, spec: Pick<ConnectorScriptSpec, 'provider'>): Promise<boolean> {
  return (await describedScript(env, spec))?.credentialBinding === true;
}

/** What the deployed script for `spec.provider` declares, or null where it declares nothing this provider's (see above). */
async function describedScript(env: ConnectorScriptEnv, spec: Pick<ConnectorScriptSpec, 'provider'>) {
  const calls = env.CONNECTOR_CALLS;
  // Called as a method on the binding, never lifted off it: an RPC stub's method is a proxy.
  if (!calls?.describeScript) return null;
  try {
    const answer = await calls.describeScript({ script: connectorScriptName(spec.provider) });
    if (answer.status !== 200) return null;
    const declared = connectorScriptDescription.safeParse(answer.body);
    return declared.success && declared.data.provider === spec.provider ? declared.data : null;
  } catch {
    return null;
  }
}

/** The credential a probe request carries, as strings. */
const secretOf = (request: ConnectorScriptCallRequest): Record<string, string> =>
  request.role === 'probe-candidate' ? request.secret : 'connection' in request ? request.connection.secret : {};

/**
 * The probes a registration hands over for `spec.provider`. D-81 (#3640): every provider's credential
 * binding is enforced, with no setting.
 *
 * In this process, through the spec's own guard. A spec with no guard has no enforcement here either,
 * and is refused before the credential is opened: an enforced binding is never answered by an
 * unguarded `fetch`.
 *
 * B16 (owner decision 2026-12-08): through the connector's script instead, where `REMOTE_CONNECTORS`
 * places the role there (the spec declares a script serving it), the spec can read its binding
 * ({@link ConnectorScriptSpec.bindings}), and the deployed script declares, asked first and with no
 * credential, that it enforces a binding carried in the call ({@link scriptEnforcesCarriedBinding}). The
 * call then carries the binding (`credentialBinding`) and the script refuses a request off it before it
 * is sent, as the guard here would. A script that does not declare it, a rebuilt one included while the
 * question cannot be put to it, is never sent the credential: the probe runs here. One rolled back
 * between the question and the call refuses the call carrying the binding, unparsed, before it sends
 * anything. A binding that cannot be read for the credential is no probe at all, as the guard here
 * refuses one.
 */
export function placedProbes(env: ConnectorScriptEnv, spec: ConnectorScriptSpec): ConnectorProbes {
  if (!spec.guard) {
    const refusal = () =>
      new Error(`${spec.provider}'s credential binding is enforced here, and its connector has no credential guard in this process, so nothing is sent with the credential (D-81)`);
    return {
      probe: async () => {
        throw refusal();
      },
      probeCandidate: async () => {
        throw refusal();
      },
    };
  }
  const local = inProcessProbes(spec);
  const bindingsOf = spec.bindings;
  if (!bindingsOf) return local;
  const scripted = scriptProbes(env, spec, (request, hopped) => ({ ...request, credentialBinding: bindingsWith(bindingsOf(secretOf(request)), hopped) }));
  const placed = async (role: ConnectorScriptRole) => (runsAsScript(env, spec, role) && (await scriptEnforcesCarriedBinding(env, spec)) ? scripted : local);
  return {
    probe: async (host, connection) => (await placed('probe')).probe(host, connection),
    probeCandidate: async (secret) => (await placed('probe-candidate')).probeCandidate(secret),
  };
}

/**
 * The `serve` of a connector whose probes run through `keyedInspection` (its own opening of the row it is
 * keyed on, so a probe is never made over another connection of the provider), with the probes placed on
 * its script as {@link placedProbes} places them: the spec declares a script serving the role,
 * `REMOTE_CONNECTORS` names the provider, the spec can read its binding, and the script declares, asked
 * first and with no credential, that it enforces a binding carried in the call. Anything else, and every
 * other role (a sweep is never placed), is `local`, exactly as before. The script's uses are recorded
 * through `io.recordUse` against the connection the probe is for, and the answer then carries none.
 */
export function placedProbeServe<Io extends { recordUse?: (use: ConnectionUseOutcomeWire) => Promise<void> }>(
  env: ConnectorScriptEnv,
  spec: Pick<ConnectorScriptSpec, 'provider' | 'script' | 'config' | 'hosts' | 'bindings' | 'hops'>,
  local: (request: ConnectorScriptCallRequest, io: Io) => Promise<ConnectorCallResponse>,
): (request: ConnectorScriptCallRequest, io: Io) => Promise<ConnectorCallResponse> {
  return async (request, io) => {
    const bindingsOf = spec.bindings;
    if ((request.role !== 'probe' && request.role !== 'probe-candidate') || !bindingsOf || !runsAsScript(env, spec, request.role)) return local(request, io);
    if (!(await scriptEnforcesCarriedBinding(env, spec))) return local(request, io);
    const make = (hopped: readonly string[]) => ({ ...request, config: spec.config(), credentialBinding: bindingsWith(bindingsOf(secretOf(request)), hopped) }) as ConnectorScriptCallRequest;
    let carried: ConnectorScriptCallRequest;
    try {
      carried = make([]);
    } catch (e) {
      return { ok: true, result: failure(`the probe could not run: ${message(e)}`), state: [], uses: [] };
    }
    // A calendar that moved to a host the platform admits: the same probe again, from the pasted address, with that host admitted.
    const { probe, uses } = await callScriptFollowing(env, spec as ConnectorScriptSpec, request.role === 'probe' ? request.connection.tenantId : null, carried, make);
    for (const use of uses) await io.recordUse?.(use);
    return { ok: true, result: probe, state: [], uses: [] };
  };
}

/**
 * The `serve` of a keyed connector's sweep, placed on its script (§5.1, D-73) where its registration declares
 * the placement (`script.sweep`, with a script serving `sweep`), `REMOTE_CONNECTORS` names the provider, the
 * spec reads its binding, the call has the connection's state to keep a door in, and the deployed script
 * declares, asked first and with no credential, that it enforces a binding carried in the call and lands a
 * sweep through a door (`sweepDoor`). Anything else, and every other role, is `local`, untouched.
 *
 * One call per chunk. Each carries the scope's state the connector names (its `sync` row and its fingerprint
 * rows), the credential's binding, and a door opened for that call's one scope in the connection's state; the
 * script lands through it and answers the state writes of what it landed, which are applied here before the
 * next call is made. The call repeats while the connector answers `more`, at most {@link
 * ConnectorScriptSweepPlacement.maxChunks} times, and stops at once when the feed it read changed between two
 * calls (`outcome.version`), leaving the rest to the next pass, which is where an unplaced sweep leaves it.
 * A call that fails ends the pass there, what it landed kept: the writes an answer carries are applied only
 * for an answer that came.
 */
export function placedSweepServe<Io extends { state?: ConnectionContext['state']; connectionState?: FirstPartyConnectionState; recordUse?: (use: ConnectionUseOutcomeWire) => Promise<void> }>(
  env: ConnectorScriptEnv,
  spec: Pick<ConnectorScriptSpec, 'provider' | 'script' | 'config' | 'hosts' | 'bindings' | 'hops'>,
  local: (request: ConnectorScriptCallRequest, io: Io) => Promise<ConnectorCallResponse>,
): (request: ConnectorScriptCallRequest, io: Io) => Promise<ConnectorCallResponse> {
  return async (request, io) => {
    const bindingsOf = spec.bindings;
    const placement = spec.script?.sweep;
    if (request.role !== 'sweep' || !bindingsOf || !placement || !io.state || !io.connectionState || !runsAsScript(env, spec, 'sweep')) return local(request, io);
    const described = await describedScript(env, spec);
    if (!described || !described.credentialBinding || described.sweepDoor !== true) return local(request, io);
    const state = io.state;
    const connectionState = io.connectionState;
    const maxChunks = Math.max(1, placement.maxChunks ?? CONNECTOR_SWEEP_MAX_CHUNKS);
    let landed = 0;
    let last: { more: boolean; outcome: Record<string, unknown> } | undefined;
    let version: unknown;
    const totals = { upserts: 0, removed: 0 };
    // One id for the pass, sent in every chunk: an event the app refused in this pass is not tried again in it.
    const passId = mintConnectorCallNonce();
    // The hosts this pass was sent on to, kept for its chunks so they do not walk the chain again, gone with the pass.
    const hopped: string[] = [];
    for (let chunk = 0; chunk < maxChunks; chunk++) {
      const carried: { key: string; value: unknown }[] = [];
      for (const key of placement.state.keys) {
        const value = await state.get(key);
        if (value !== undefined && value !== null) carried.push({ key, value });
      }
      for (const prefix of placement.state.prefixes) carried.push(...(await state.list(prefix)));
      // A state the contract would refuse to carry is a scope this sweep cannot place: it stays in process, whole.
      // The contract counts bytes, and the answer carries the state back with the chunk's writes added, so the
      // call is placed only while the state is well inside it.
      if (carried.length > CONNECTOR_CALL_STATE_MAX_KEYS || new TextEncoder().encode(JSON.stringify(carried)).length > CONNECTOR_CALL_STATE_MAX_BYTES / 2) {
        if (chunk === 0) return local(request, io);
        return { ok: true, result: sweptResult(landed, true, last?.outcome ?? {}, totals), state: [], uses: [] };
      }
      let response: ConnectorCallResponse;
      try {
        for (;;) {
          response = await scriptReconcile(
            env,
            spec as ConnectorScriptSpec,
            {
              state: connectionState,
              request: { ...request, state: carried, config: { ...spec.config(), landingsPerPass: String(placement.chunk), passId, ...(placement.chunkBytes === undefined ? {} : { landingBytesPerPass: String(placement.chunkBytes) }) }, credentialBinding: bindingsWith(bindingsOf(request.connection.secret), hopped) } as Extract<ConnectorScriptCallRequest, { role: 'sweep' }>,
              landings: { operations: [request.binding.operation], uploads: 0 },
              seconds: CONNECTOR_LANDING_DOOR_MAX_SECONDS,
            },
            hopped,
          );
          const next = response.ok ? undefined : hopToAdmit(spec, request, hopped, response.hop?.host);
          // A moved calendar: the same chunk again with that host admitted. It lands nothing, writes nothing, and is no chunk
          // of the ten; its door was closed with the call, and the next call opens its own.
          if (next === undefined) {
            if (!response.ok && response.hop !== undefined) await io.recordUse?.(MOVED_CALENDAR_USE);
            break;
          }
          hopped.push(next);
        }
      } catch (e) {
        // Nothing of this call is kept: its writes were never answered. What earlier chunks landed stands.
        if (chunk === 0) throw e;
        sweepChunkFailed(spec.provider, request, chunk, e);
        return { ok: true, result: sweptResult(landed, true, last?.outcome ?? {}, totals), state: [], uses: [] };
      }
      for (const use of response.uses) await io.recordUse?.(use);
      if (!response.ok) {
        if (chunk === 0) return { ...response, uses: [] };
        sweepChunkFailed(spec.provider, request, chunk, response.error);
        return { ok: true, result: sweptResult(landed, true, last?.outcome ?? {}, totals), state: [], uses: [] };
      }
      for (const write of response.state) await state.put(write.key, write.value);
      const result = response.result as { landed?: unknown; more?: unknown; outcome?: Record<string, unknown> } | null;
      const outcome = result?.outcome;
      if (!outcome || typeof result?.landed !== 'number') return { ok: true, result: response.result, state: [], uses: [] };
      landed += result.landed;
      totals.upserts += typeof outcome.upserts === 'number' ? outcome.upserts : 0;
      totals.removed += typeof outcome.removed === 'number' ? outcome.removed : 0;
      const more = result.more === true;
      const changed = chunk > 0 && outcome.version !== undefined && version !== undefined && outcome.version !== version;
      version = outcome.version;
      last = { more, outcome };
      // A pass that could not finish says so as the connector's own sweep does: the scope's outcome, not a failed call.
      if (outcome.ok !== true || !more) break;
      if (changed) break;
    }
    return { ok: true, result: sweptResult(landed, last?.more === true, last?.outcome ?? {}, totals), state: [], uses: [] };
  };
}

/** One line for a later chunk that failed: which, and the status or that it was unreachable; nothing the provider said. */
function sweepChunkFailed(provider: string, request: { connection: { id: string | null } }, chunk: number, why: unknown): void {
  const text = why instanceof Error ? why.message : typeof why === 'string' ? why : '';
  const status = /\bHTTP (\d{3})\b/.exec(text)?.[1] ?? 'unreachable';
  console.warn(JSON.stringify({ connector: 'sweep-chunk', provider, connectionId: request.connection.id, chunk, outcome: 'failed', status }));
}

/** The pass's answer: the last chunk's outcome, with what every chunk landed summed, and the feed's version left out. */
function sweptResult(landed: number, more: boolean, outcome: Record<string, unknown>, totals: { upserts: number; removed: number }) {
  const { version: _, ...rest } = outcome;
  return { landed, more, outcome: outcome.ok === true ? { ...rest, upserts: totals.upserts, removed: totals.removed, changed: landed > 0 } : rest };
}

/**
 * The probes served by the connector's script. `carry` adds what an enforced call carries beside the
 * credential (its binding); it may throw, which is a probe that could not run, and nothing is sent.
 *
 * A stored credential that cannot be opened (no live connection, a value that is not a string) throws
 * before anything is sent, as {@link inProcessProbes} does for the same credential, so the verify route
 * answers it as the platform's fault rather than as a probe's verdict.
 */
function scriptProbes(env: ConnectorScriptEnv, spec: ConnectorScriptSpec, carry: (request: ConnectorScriptCallRequest, hopped: readonly string[]) => ConnectorScriptCallRequest): ConnectorProbes {
  return {
    probe: async (host, connection) => {
      const opened = await openFor(host, connection, spec.provider);
      if (!opened.ok) throw new Error(opened.refused);
      try {
        const plain = probeRequest(spec, connection, opened, await probeStateOf(host, spec, opened.open));
        const { probe, uses } = await callScriptFollowing(env, spec, connection.tenantId, carry(plain, []), (hopped) => carry(plain, hopped));
        for (const use of uses) await host.admin.recordConnectionUse(opened.open.id, use, { tenantId: tenantIdSchema.parse(connection.tenantId) });
        return probe;
      } catch (e) {
        return failure(`the probe could not run: ${message(e)}`);
      }
    },
    probeCandidate: async (secret) => {
      const plain = candidateRequest(spec, secret);
      let request: ConnectorScriptCallRequest;
      try {
        request = carry(plain, []);
      } catch (e) {
        return failure(`the probe could not run: ${message(e)}`);
      }
      return (await callScriptFollowing(env, spec, null, request, (hopped) => carry(plain, hopped))).probe;
    },
  };
}

/**
 * The `connector:<provider>` dispatch, in this process, over the contract. The drain's context opens
 * the connection (`ctx.connection`), which is the platform's: its `fetch` is bound to the drain's
 * timeout and records each call against the connection as it happens, so the uses the answer reports
 * again are not recorded twice. The binding is read from the platform's store and handed in the call,
 * and the connector lands through `door`, as the connection, into the one scope the event came from.
 *
 * Two things are the platform's to decide before the connector runs, as they were when the connector
 * decided them itself with the platform in reach: an event it does not route is ignored, and a binding
 * whose key the connection does not hold yet is retried rather than landed (the landing pass writes a
 * binding before its grant, and a landing without the key would be a terminal 403). What the connector
 * throws reaches the drain as it was thrown, so its status still decides terminality and attribution;
 * what a connector answers as a failure (Bolagsverket, #3377) reaches it as a {@link ConnectorCallFailed}
 * carrying the same status, origin and code.
 *
 * #3377 added, for a connector with no bindings (Scrive, which lands where its own ledger says):
 * `bindings` and `scope` are optional, and a call made without them carries `binding: null` and no
 * door; `delivery` hands the call its live connection state and the delivery's doors
 * ({@link InProcessCall}); `quietWithout` names the event types the platform ignores, rather than
 * fails, for a tenant that holds no live connection (a withdrawal of something never sent).
 *
 * #3530 step 6: `own` is the dispatch a named environment given connections of its own runs. It opens
 * the delivering scope's OWN connection (`ctx.connection(provider, { own: true })`) and never the
 * tenant's, which is production's, and `quietWithout` then asks whether the scope holds one of its own.
 *
 * #3377 (Bolagsverket): `config` sends the spec's configuration on the dispatch, as a probe sends it,
 * so the connector answers from the call alone. Per wiring rather than for every spec, because a
 * connector reads a call's own `config` over what its caller hands beside it, and only a connector
 * moved onto it has been checked to read the same values either way.
 *
 * #3377 (D-73's state half): `carried`, with a spec that names `carriedState`, carries the rows the
 * connector names in the call instead of handing the state live, and applies the writes it answers
 * fenced on the lease the connector names (`withCarriedState`). A call that finds the lease held is
 * thrown as `CarriedStateBusy` before anything is read or sent, which the routed dispatch
 * (`connectorDispatchHandler`) defers to a later pass without spending an attempt.
 *
 * #3377 (D-73's delivery half): `opened`, with a spec that names `deliveryOpens`, opens the sealed cells
 * and attachments the connector names here and carries them in the call (`opened`, the bytes beside it)
 * instead of handing the delivery's doors (`delivery`). Only on a call that also carries its ledger
 * (`carried`): the names are read off the rows the call carries, inside its lease, so a redelivery opens
 * nothing and the dispatch reads the same rows that decided what was opened. With the ledger live, the
 * two reads could part, so `opened` hands the delivery's doors instead, as `delivery` does.
 */
export function placedDispatch(
  spec: ConnectorScriptSpec,
  deps: {
    bindings?: PlatformBindings;
    /** The scope door, handed the tenant the connection was opened at (K-68). */
    scope?: (...args: [...Parameters<ConnectorScopeDoor>, of: ConnectionOfTenant]) => ReturnType<ConnectorScopeDoor>;
    delivery?: true;
    opened?: true;
    quietWithout?: readonly string[];
    own?: true;
    config?: true;
    carried?: true;
    /**
     * D-73's Bolagsverket pilot: this environment's switches, read for a spec whose script serves `dispatch`
     * (`CONNECTOR_DISPATCH_HOP`, `CONNECTOR_HOP_TIMING`). Absent, every lookup runs in this process.
     */
    env?: ConnectorScriptEnv;
  },
): ConnectorHandler {
  return async (ctx, event) => {
    if (spec.events && !spec.events.includes(event.type)) return;
    if (deps.quietWithout?.includes(event.type)) {
      const live = deps.own
        ? await ctx.admin.openConnection(ctx.tenantId, ctx.vertical, spec.provider, undefined, scopeIdSchema.parse(ctx.scopeId), { recorded: true })
        : await ctx.admin.openConnection(ctx.tenantId, ctx.vertical, spec.provider);
      if (!live) return;
    }
    const conn = deps.own ? await ctx.connection(spec.provider, { own: true }) : await ctx.connection(spec.provider);
    // `ctx.connection` opened it at the delivering scope's tenant, so the calls on it name that tenant (K-68).
    const of = { tenantId: ctx.tenantId };
    const stored = deps.bindings ? await deps.bindings.read(ctx.admin, conn.id, ctx.scopeId, of) : null;
    if (stored && !(await conn.grants()).includes(stored.permission as never)) {
      throw new Error(
        `connection ${conn.id} does not hold '${stored.permission}' on scope ${ctx.scopeId} yet, so the answer ` +
          `could not land; retried once the connector pass delivers the grant`,
      );
    }
    const secret: Record<string, string> = {};
    for (const [key, value] of Object.entries(conn.secret as Record<string, unknown>)) {
      if (typeof value !== 'string') throw new Error(`the stored credential of connection ${conn.id} holds a non-string value under '${key}'`);
      secret[key] = value;
    }
    const request = (state: ConnectorCallState, opened?: ConnectorCallOpened): ConnectorScriptCallRequest => ({
      role: 'dispatch',
      provider: spec.provider,
      connection: {
        id: conn.id,
        tenantId: ctx.tenantId,
        vertical: ctx.vertical,
        provider: spec.provider,
        // The drain's opened connection carries no account, and a provider with one connection per
        // (tenant, vertical) names none: Bolagsverket's probe answers `accountRef: null`.
        externalAccountRef: null,
        expiresAt: conn.expiresAt === null ? null : instant.parse(conn.expiresAt),
        secret,
      },
      scopeId: ctx.scopeId,
      binding: stored ? contractBindingOf(stored) : null,
      event,
      state,
      ...(deps.config ? { config: spec.config() } : {}),
      ...(opened ? { opened } : {}),
    });
    // Opened only on a call that carries its ledger: what to open and whether the dispatch sends are then read
    // off the same rows, inside the lease. Over a live ledger a concurrent write could land between the two
    // reads, and the dispatch would find a cell nobody opened, so the delivery's doors are handed instead.
    const opens = Boolean(deps.opened && deps.carried && spec.carriedState && spec.deliveryOpens);
    const doors = Boolean(deps.delivery || (deps.opened && !opens));
    const io: InProcessCall = {
      // The drain's `fetch` records each call it makes; a refused one never reaches it, so the guard records it.
      fetch: spec.guard
        ? spec.guard(conn.fetch, { provider: spec.provider, connectionId: conn.id, secret, recordRefusal: (use) => ctx.admin.recordConnectionUse(conn.id, use, of) })
        : conn.fetch,
      ...(deps.scope ? { scope: (id, scope) => deps.scope!(id, scope, of) } : {}),
      ...(doors ? { delivery: { unseal: (sealed) => conn.unseal(sealed), openAttachmentStream: (id) => conn.openAttachmentStream(id) } } : {}),
      rethrow: true,
    };
    // Opened: the platform opens what the connector names for this delivery, read off the rows the call
    // carries, and the call carries it; no door into the connection goes beside it.
    const serve = async (carried: ConnectorCallState, ledger: Pick<ConnectionContext['state'], 'get'>, live: InProcessCall) => {
      if (!opens || !spec.deliveryOpens) return spec.serve(request(carried), live);
      const opening = await openDelivery(conn, await spec.deliveryOpens(event, ledger));
      try {
        return await spec.serve(request(carried, opening.opened), { ...live, attachments: opening.streams });
      } finally {
        await opening.release();
      }
    };
    // D-73's Bolagsverket pilot: a lookup whose spec's script serves `dispatch`, placed there or timed both ways.
    // Only a call handed nothing but a scope door: no state, nothing opened, no delivery doors.
    if (deps.env && !deps.carried && !opens && !doors && hasScriptFor(spec, 'dispatch')) {
      const placed = runsAsScript(deps.env, spec, 'dispatch') && listed(deps.env.CONNECTOR_DISPATCH_HOP, spec.provider);
      const timed = listed(deps.env.CONNECTOR_HOP_TIMING, spec.provider);
      if (placed || timed) {
        if (!deps.scope) throw new Error(`${spec.provider}'s lookup is handed no scope to land in`);
        const landIn = deps.scope;
        await hopDispatch(deps.env, spec, {
          request: request([]),
          secret,
          tenantId: ctx.tenantId,
          operation: stored?.operation ?? null,
          io,
          land: async (operation, input) => (await landIn(conn.id, ctx.scopeId, of)).invoke(operation, input),
          recordUse: (use) => ctx.admin.recordConnectionUse(conn.id, use, of),
          placed,
          timed,
        });
        return;
      }
    }
    const state = connectionStateOf(ctx.admin, conn.id, of);
    // Carried: the rows the connector names ride in the call and its writes are applied here, fenced on the
    // instance's lease. Otherwise a delivery is handed its state live and writes through it.
    const response =
      deps.carried && spec.carriedState
        ? await withCarriedState(state, spec.carriedState({ role: 'dispatch', event }), (carried) => serve(carried, rowsOf(carried), io))
        : await serve([], state, { ...io, ...(doors ? { state } : {}) });
    if (!response.ok) throw new ConnectorCallFailed(response);
    if (response.state.length > 0) throw new Error(`the ${spec.provider} connector answered state writes to a call handed its state live, which writes through it`);
  };
}

/** One side of a timed lookup that ran and answered: its clock, the provider's share of it, and what it would land. */
interface DispatchSample {
  readonly totalMs: number;
  readonly providerMs: number;
  readonly response: ConnectorCallResponse;
  readonly land: ConnectorCallLandings;
}

/**
 * The script's side of a lookup. `answered` is a contract answer; every other outcome names why the script
 * could not answer, so a missing or older script reads as such in the timing line and in the placed error:
 * `unbound` (this control plane has no route to the router), `unreachable` (the route threw), `missing` (503:
 * not deployed, or still propagating), `outdated` (404 or 405: deployed before the lookup), `refused` (another
 * status: the router or the script refused the call itself), `malformed` (not a contract answer, or one that
 * writes state, which a lookup never does).
 */
type ScriptDispatchSample =
  | ({ readonly outcome: 'answered'; readonly httpStatus: 200 } & DispatchSample)
  | { readonly outcome: 'unbound' | 'unreachable' | 'missing' | 'outdated' | 'refused' | 'malformed'; readonly httpStatus: number | null; readonly totalMs: number };

/** The provider's share of a sample: the durations of the requests its uses record. */
const providerMsOf = (uses: readonly ConnectionUseOutcomeWire[]): number => uses.reduce((sum, u) => sum + (u.durationMs ?? 0), 0);

/** What the timing line says of a sample: durations and outcome, never its error text, its result or what it lands. */
function sampleFacts(sample: DispatchSample | { threw: true; totalMs: number }) {
  if ('threw' in sample) return { outcome: 'threw', totalMs: sample.totalMs };
  const r = sample.response;
  return {
    outcome: r.ok ? 'ok' : 'failed',
    totalMs: sample.totalMs,
    providerMs: sample.providerMs,
    ...(r.ok ? {} : { refused: r.refused, ...(r.status !== undefined ? { status: r.status } : {}), ...(r.origin !== undefined ? { origin: r.origin } : {}) }),
    providerCalls: r.uses.length,
    landings: sample.land.length,
  };
}

/**
 * D-73's Bolagsverket pilot: one lookup placed on the provider's script (`placed`), timed both ways (`timed`), or
 * both. The landing side's landings are landed here, in order, through the binding's operation and nothing else,
 * as the connection, and then its failure is raised, which is what the in-process lookup leaves: its rows and its
 * error. A landing the scope refuses is raised as the in-process call would have answered it. The script's uses
 * are recorded against the connection (they are real provider requests); this process's are recorded as it makes
 * them, as before.
 */
async function hopDispatch(
  env: ConnectorScriptEnv,
  spec: ConnectorScriptSpec,
  call: {
    request: ConnectorScriptCallRequest;
    secret: Readonly<Record<string, string>>;
    tenantId: string;
    /** The stored binding's operation: the one operation a lookup may land through. */
    operation: string | null;
    io: InProcessCall;
    land(operation: string, input: unknown): Promise<unknown>;
    recordUse(use: ConnectionUseOutcomeWire): Promise<void>;
    placed: boolean;
    timed: boolean;
  },
): Promise<void> {
  const bindingsOf = spec.bindings;
  if (!bindingsOf) throw new Error(`${spec.provider}'s lookup cannot go to its script: its registration reads no credential binding to carry (D-81)`);

  const inProcess = async (): Promise<DispatchSample | { threw: true; totalMs: number; error: unknown }> => {
    const land: { operation: string; input: unknown }[] = [];
    const started = Date.now();
    try {
      // The same call, handed a door that keeps each landing instead of making it, so neither side lands inside its clock.
      const response = await spec.serve(call.request, {
        ...call.io,
        scope: async () => ({
          invoke: async (operation: string, input?: unknown) => {
            land.push({ operation, input });
            return undefined;
          },
        }),
      });
      return { totalMs: Date.now() - started, providerMs: providerMsOf(response.uses), response, land };
    } catch (error) {
      return { threw: true, totalMs: Date.now() - started, error };
    }
  };

  const viaScript = async (): Promise<ScriptDispatchSample> => {
    const calls = env.CONNECTOR_CALLS;
    // Called as a method on the binding, never lifted off it: an RPC stub's method is a proxy.
    if (!calls?.callScript) return { outcome: 'unbound', httpStatus: null, totalMs: 0 };
    const started = Date.now();
    let answer: ConnectorCallTransportResult;
    try {
      answer = await calls.callScript(
        { script: connectorScriptName(spec.provider), tenantId: call.tenantId, hosts: spec.hosts() },
        // The router sends a dispatch to a script only with what was opened for it: nothing, for a lookup.
        // D-81, B16: the credential's binding goes with it, for the script to enforce.
        { ...call.request, opened: { cells: [], attachments: [] }, credentialBinding: bindingsOf(call.secret) },
      );
    } catch {
      return { outcome: 'unreachable', httpStatus: null, totalMs: Date.now() - started };
    }
    const totalMs = Date.now() - started;
    if (answer.status !== 200) {
      const outcome = answer.status === 503 ? 'missing' : answer.status === 404 || answer.status === 405 ? 'outdated' : 'refused';
      return { outcome, httpStatus: answer.status, totalMs };
    }
    const parsed = connectorCallResponse.safeParse(answer.body);
    if (!parsed.success) return { outcome: 'malformed', httpStatus: 200, totalMs };
    const response = parsed.data;
    if (response.ok && (response.state.length > 0 || (response.swaps?.length ?? 0) > 0 || (response.holds?.length ?? 0) > 0)) {
      return { outcome: 'malformed', httpStatus: 200, totalMs };
    }
    return { outcome: 'answered', httpStatus: 200, totalMs, providerMs: providerMsOf(response.uses), response, land: response.land ?? [] };
  };

  let local: Awaited<ReturnType<typeof inProcess>> | undefined;
  let script: ScriptDispatchSample;
  if (call.timed) {
    const scriptFirst = Math.random() < 0.5;
    if (scriptFirst) {
      script = await viaScript();
      local = await inProcess();
    } else {
      local = await inProcess();
      script = await viaScript();
    }
    const both = script.outcome === 'answered' && !('threw' in local) ? { script, local } : null;
    console.log(
      JSON.stringify({
        connector: 'connector-hop-timing',
        provider: spec.provider,
        role: 'dispatch',
        answeredBy: call.placed ? 'script' : 'in-process',
        order: scriptFirst ? 'script-first' : 'in-process-first',
        inProcess: sampleFacts(local),
        script: script.outcome === 'answered' ? { ...sampleFacts(script), httpStatus: 200 } : { outcome: script.outcome, httpStatus: script.httpStatus, totalMs: script.totalMs },
        // What the hop costs: the wall clock beyond the provider's own share, script minus in-process.
        hopMs: both ? both.script.totalMs - both.script.providerMs - (both.local.totalMs - both.local.providerMs) : null,
        // The same verdict both ways: success or failure, a refusal, and as many landings through the same operations.
        agree: both
          ? both.script.response.ok === both.local.response.ok &&
            (both.script.response.ok || both.local.response.ok || both.script.response.refused === (both.local.response as { refused: boolean }).refused) &&
            JSON.stringify(both.script.land.map((l) => l.operation)) === JSON.stringify(both.local.land.map((l) => l.operation))
          : null,
      }),
    );
  } else {
    script = await viaScript();
  }
  // The script's provider requests are real ones: recorded against the connection whichever side lands.
  if (script.outcome === 'answered') for (const use of script.response.uses) await call.recordUse(use);

  let landing: DispatchSample;
  if (call.placed) {
    if (script.outcome !== 'answered') {
      throw new Error(
        `the ${spec.provider} connector script could not serve the lookup (${script.outcome}${script.httpStatus !== null ? `, HTTP ${script.httpStatus}` : ''}); nothing was landed, and it is not served in this process instead`,
      );
    }
    landing = script;
  } else {
    if (!local) throw new Error('unreachable: an in-process lookup that was not run');
    if ('threw' in local) throw local.error;
    landing = local;
  }
  for (const { operation, input } of landing.land) {
    if (call.operation === null || operation !== call.operation) {
      throw new Error(`the ${spec.provider} lookup answered a landing through '${operation}', which is not its binding's operation; nothing more lands`);
    }
    try {
      await call.land(operation, input);
    } catch (e) {
      // As the in-process call answers a landing its scope refused: the platform's refusal, with its status and code.
      throw new ConnectorCallFailed({ ok: false, refused: isConnectorRefusal(e), error: (message(e) || 'the landing failed').slice(0, ERROR_MAX), uses: [], ...connectorCallFailureOf(e) });
    }
  }
  if (!landing.response.ok) throw new ConnectorCallFailed(landing.response);
  if (landing.response.state.length > 0) throw new Error(`the ${spec.provider} connector answered state writes to a lookup, which writes none`);
}

/** A carried call's rows, read as the ledger they are. */
const rowsOf = (carried: ConnectorCallState): Pick<ConnectionContext['state'], 'get'> => {
  const rows = new Map(carried.map((r) => [r.key, r.value]));
  return { get: async (key) => rows.get(key) };
};

/**
 * Open what a dispatch's call carries (#3377): each named cell by the connection's key, its value carried
 * beside the cell it came from, and each named attachment as a stream, declared in the call and its bytes
 * handed beside it in the same order. An attachment the scope does not hold is left out, so the connector
 * reads it as the door would have answered it. `release` cancels a stream the call left unread.
 */
async function openDelivery(
  conn: Pick<DeliveryConnection, 'unseal' | 'openAttachmentStream'>,
  names: { cells: readonly SealedSecret[]; attachments: readonly string[] },
): Promise<{ opened: ConnectorCallOpened; streams: OpenedAttachmentStream['body']['stream'][]; release(): Promise<void> }> {
  const streams: OpenedAttachmentStream['body']['stream'][] = [];
  const release = async () => {
    for (const stream of streams) {
      try {
        await stream.getReader().cancel();
      } catch {
        // Read already, or still locked by its reader: nothing left to release.
      }
    }
  };
  try {
    const cells: ConnectorCallOpened['cells'] = [];
    for (const cell of names.cells) cells.push({ keyId: cell.keyId, ciphertext: cell.ciphertext, value: await conn.unseal(cell) });
    const attachments: ConnectorCallOpened['attachments'] = [];
    for (const id of names.attachments) {
      const opened = await conn.openAttachmentStream(id);
      if (!opened) continue;
      streams.push(opened.body.stream);
      attachments.push({ id, filename: opened.record.filename, contentType: opened.contentType, length: opened.body.length });
    }
    return { opened: { cells, attachments }, streams, release };
  } catch (e) {
    await release();
    throw e;
  }
}

/**
 * The `prepare` role, over the contract (#3377, WooCommerce first): a credential a person entered,
 * finished by its connector before the relay checks and stores it. Its answer carries the credential
 * to store, so it is served in this process alone, whatever `REMOTE_CONNECTORS` names: the call is no
 * member of what the router sends a script.
 *
 * A refusal the connector answers becomes the relay's own, with its status and words. Anything else
 * that is not a preparation is this platform's fault, and says so without quoting the answer. No
 * connection holds the candidate yet, so no use is recorded.
 *
 * `config` is the deployment's configuration, carried in the call. `guardsStored` holds the call's egress to
 * the credential the connection holds as well as the candidate, for a connector whose preparation signs in
 * with what is stored (Microsoft 365's waiting certificate); the candidate's value wins where both have one.
 *
 * `previousFields` names the only fields of the stored credential the call carries, for a connector that
 * judges a replacement by less than the whole of it (Stripe, by its account); absent, all of it goes.
 */
export function inProcessPrepare(spec: {
  readonly provider: string;
  readonly guard: CredentialGuard;
  readonly guardsStored?: true;
  readonly previousFields?: readonly string[];
  config?(): Record<string, string>;
  serve(request: ConnectorPrepareCall, io: { fetch: FetchLike }): Promise<ConnectorCallResponse>;
}): ConnectionCandidatePrepare {
  return async (candidate, previous) => {
    const carried = previous && spec.previousFields ? Object.fromEntries(Object.entries(previous).filter(([key]) => spec.previousFields!.includes(key))) : previous;
    const response = await spec.serve(
      { role: 'prepare', provider: spec.provider, candidate, ...(carried ? { previous: carried } : {}), ...(spec.config ? { config: spec.config() } : {}) },
      { fetch: spec.guard(globalFetch, { provider: spec.provider, connectionId: null, secret: spec.guardsStored ? { ...previous, ...candidate } : candidate }) },
    );
    if (!response.ok) throw new ConnectorCallFailed(response);
    if (response.state.length > 0) throw new Error(`the ${spec.provider} connector wrote connector state, which a preparation never does`);
    const result = connectorPrepareResult.safeParse(response.result);
    if (!result.success) throw new Error(`the ${spec.provider} connector answered a preparation that does not read as one`);
    if ('refusal' in result.data) throw new ConnectionRelayError(result.data.refusal.error, result.data.refusal.status);
    return result.data;
  };
}

/**
 * The `bind` role, in this process, over the contract (#3377, Microsoft 365 first): the platform opens
 * the connection the binding is for (`openFirstPartyConnection`, which refuses any connection but
 * `row.id`), sends its credential, the scope, the options as declared and the deployment's configuration
 * (`config`), and answers the options the connector normalised (`connectorBindResult`). Storing the binding is the caller's: a first-party
 * connector's bindings keep the key and shape its own code writes, so no row moves.
 *
 * A bind is made while a person waits on the form, so what the connector throws reaches the route as
 * it was thrown and its status is the answer's. Each use is recorded as it settles, beneath that
 * throw ({@link InProcessCall.recordUse}); a connector that answers uses instead has them recorded
 * once the call returns.
 */
export function placedBind(
  spec: ConnectorScriptSpec,
  io: { timeoutMs?: number } = {},
): (
  host: ScopeHost,
  row: { id: string; tenantId: string; vertical: string; ownerScopeId?: string | null },
  scopeId: string,
  options: Record<string, unknown>,
) => Promise<Record<string, unknown>> {
  return async (host, row, scopeId, options) => {
    // Read per bind, so a missing setting fails that bind alone.
    const config = spec.config();
    const conn = await openFirstPartyConnection(
      host,
      // A scope's own connection (#3530 step 6, an environment's) opens as that scope's; the tenant's as before.
      { tenantId: row.tenantId, vertical: row.vertical, provider: spec.provider, connectionId: row.id, ownerScopeId: row.ownerScopeId ?? null },
      { fetch: globalFetch, ...(io.timeoutMs !== undefined ? { timeoutMs: io.timeoutMs } : {}), ...(spec.guard ? { guard: spec.guard } : {}) },
    );
    const id = conn.connection.id;
    const secret: Record<string, string> = {};
    for (const [key, value] of Object.entries(conn.secret as Record<string, unknown>)) {
      if (typeof value !== 'string') throw new Error(`the stored credential of connection ${id} holds a non-string value under '${key}'`);
      secret[key] = value;
    }
    const response = await spec.serve(
      {
        role: 'bind',
        provider: spec.provider,
        connection: {
          id,
          tenantId: tenantIdSchema.parse(row.tenantId),
          vertical: row.vertical,
          provider: spec.provider,
          externalAccountRef: conn.connection.externalAccountRef,
          expiresAt: conn.connection.expiresAt === null ? null : instant.parse(conn.connection.expiresAt),
          secret,
        },
        scopeId: scopeIdSchema.parse(scopeId),
        options,
        // The deployment's configuration rides in the call (#3377): which hosts the options resolve against.
        ...(Object.keys(config).length > 0 ? { config } : {}),
      },
      // The opened egress is bounded and guarded, and records nothing: the connector records each use.
      { fetch: conn.unrecordedFetch, recordUse: conn.recordUse, rethrow: true },
    );
    for (const use of response.uses) await host.admin.recordConnectionUse(id, use, { tenantId: tenantIdSchema.parse(row.tenantId) });
    if (!response.ok) throw new ConnectorCallFailed(response);
    if (response.state.length > 0) throw new Error(`the ${spec.provider} connector wrote connector state, which a bind never does`);
    const result = connectorBindResult.safeParse(response.result);
    if (!result.success) throw new Error(`the ${spec.provider} connector answered a binding that does not read as one`);
    return result.data.options;
  };
}

/**
 * The `send` role, in this process, over the contract (#3377, Microsoft 365 first): the kernel's
 * `MailSender.send` for a connector that sends mail. The email relay has already chosen the connection
 * (the one tenant connection whose senders cover the `from`), validated the message and read its
 * attachments as that connection; this opens that connection (`openFirstPartyConnection`, which refuses
 * any connection but `row.id`, held to the row's owner: the tenant's for the tenant's mail, and a named
 * environment's own for that environment's mail, #3530 step 6, which the relay chose among that scope's
 * own connections alone), sends its credential, the message with each attachment named by file and size, and
 * the deployment's configuration in the call, and hands beside it the attachments' bytes, the
 * connection's state live (the connector records the sender as verified) and the use recorder.
 *
 * What the connector throws reaches the relay as it was thrown, so the provider's `status` and a
 * throttle's `retryAfter` still decide whether a queued send is retried (#2102). Each use is recorded
 * as it settles, beneath that throw; a connector that answers uses instead has them recorded once the
 * call returns. The answer is the kernel's `MailSendResult`.
 */
export function placedSend(
  spec: ConnectorScriptSpec,
  io: { timeoutMs?: number; env?: ConnectorScriptEnv } = {},
): (
  host: ScopeHost,
  row: Pick<Connection, 'id' | 'tenantId' | 'vertical'> & { ownerScopeId?: string | null },
  mail: OutboundMail,
) => Promise<MailSendResult> {
  return async (host, row, mail) => {
    // Read per send, so a missing setting fails that send alone.
    const config = spec.config();
    const conn = await openFirstPartyConnection(
      host,
      { tenantId: row.tenantId, vertical: row.vertical, provider: spec.provider, connectionId: row.id, ownerScopeId: row.ownerScopeId ?? null },
      { fetch: globalFetch, ...(io.timeoutMs !== undefined ? { timeoutMs: io.timeoutMs } : {}), ...(spec.guard ? { guard: spec.guard } : {}) },
    );
    const id = conn.connection.id;
    const secret: Record<string, string> = {};
    for (const [key, value] of Object.entries(conn.secret as Record<string, unknown>)) {
      if (typeof value !== 'string') throw new Error(`the stored credential of connection ${id} holds a non-string value under '${key}'`);
      secret[key] = value;
    }
    const { attachments, ...message } = mail;
    // §5.2: placed on the connector's script, where its registration declares one serving `send` and
    // `REMOTE_CONNECTORS` selects it. D-81 holds there as it does for a probe (B16): only where the spec can
    // read its binding and the deployed script declares that it enforces a binding carried in the call,
    // which the send then carries. Otherwise it is served here, through the guard.
    const bindingsOf = spec.bindings;
    if (io.env && bindingsOf && runsAsScript(io.env, spec, 'send') && (await scriptEnforcesCarriedBinding(io.env, spec))) {
      const response = await scriptSend(io.env, spec, {
        state: conn.state,
        request: {
          role: 'send',
          provider: spec.provider,
          connection: {
            id,
            tenantId: tenantIdSchema.parse(row.tenantId),
            vertical: row.vertical,
            provider: spec.provider,
            externalAccountRef: conn.connection.externalAccountRef,
            expiresAt: conn.connection.expiresAt === null ? null : instant.parse(conn.connection.expiresAt),
            secret,
          },
          message: { ...message, attachments: attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, size: a.content.byteLength })) },
          state: [],
          ...(Object.keys(config).length > 0 ? { config } : {}),
          credentialBinding: bindingsOf(secret),
        },
        attachments: attachments.map((a) => a.content),
      });
      // No provider call went through this process's recorded egress: the uses the script reports are recorded here.
      for (const use of response.uses) await host.admin.recordConnectionUse(id, use, { tenantId: tenantIdSchema.parse(row.tenantId) });
      if (!response.ok) throw new ConnectorCallFailed(response);
      if (response.state.length > 0) throw new Error(`the ${spec.provider} connector script answered state writes for a send, which a send over a hop never writes`);
      const result = connectorSendResult.safeParse(response.result);
      if (!result.success) throw new Error(`the ${spec.provider} connector script answered a send that does not read as one`);
      const { messageId, ...outcome } = result.data;
      return { ...outcome, ...(messageId !== undefined ? { messageId } : {}) };
    }
    const response = await spec.serve(
      {
        role: 'send',
        provider: spec.provider,
        connection: {
          id,
          tenantId: tenantIdSchema.parse(row.tenantId),
          vertical: row.vertical,
          provider: spec.provider,
          externalAccountRef: conn.connection.externalAccountRef,
          expiresAt: conn.connection.expiresAt === null ? null : instant.parse(conn.connection.expiresAt),
          secret,
        },
        message: { ...message, attachments: attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, size: a.content.byteLength })) },
        state: [],
        // The deployment's configuration rides in the call: which hosts the message is signed in and sent through.
        ...(Object.keys(config).length > 0 ? { config } : {}),
      },
      // The opened egress is bounded and guarded, and records nothing: the connector records each use.
      {
        fetch: conn.unrecordedFetch,
        recordUse: conn.recordUse,
        state: conn.state,
        mail: { attachments: attachments.map((a) => a.content) },
        rethrow: true,
      },
    );
    for (const use of response.uses) await host.admin.recordConnectionUse(id, use, { tenantId: tenantIdSchema.parse(row.tenantId) });
    if (!response.ok) throw new ConnectorCallFailed(response);
    if (response.state.length > 0) throw new Error(`the ${spec.provider} connector answered state writes for a send, which it writes through the state it is handed`);
    const result = connectorSendResult.safeParse(response.result);
    if (!result.success) throw new Error(`the ${spec.provider} connector answered a send that does not read as one`);
    const { messageId, ...outcome } = result.data;
    return { ...outcome, ...(messageId !== undefined ? { messageId } : {}) };
  };
}

/**
 * One `send` over the hop to the connector's script (connector-scripts.md §5.2, owner decision 2026-12-08).
 *
 * A nonce is minted, the call is built carrying it, and the nonce is claimed in the connection's own state
 * bound to the digest of the call's canonical body (`connectorScriptCallBody`, the bytes the router sends),
 * before anything leaves this process. The script's door consumes it before it sends anything, through
 * the egress worker's line ({@link consumeConnectorScriptNonce}). Whatever the call does (answers, fails,
 * throws), the nonce is closed once it is over, so a consume that arrives afterwards is refused. A call
 * that could not be made, or answered something else, throws: the relay retries a send it was not told
 * was sent, and the retry carries a fresh nonce.
 */
async function scriptSend(
  env: ConnectorScriptEnv,
  spec: ConnectorScriptSpec,
  call: { state: FirstPartyConnectionState; request: Extract<ConnectorScriptCallRequest, { role: 'send' }>; attachments: readonly Uint8Array[] },
): Promise<ConnectorCallResponse> {
  const calls = env.CONNECTOR_CALLS;
  // Called as a method on the binding, never lifted off it: an RPC stub's method is a proxy.
  if (!calls?.callScript) throw new Error(`${spec.provider} sends as a script here, and this control plane has no route to it (CONNECTOR_CALLS.callScript)`);
  const nonce = mintConnectorCallNonce();
  const request = { ...call.request, nonce };
  await claimConnectorNonce(call.state, { nonce, digest: await connectorSendNonceDigest(connectorScriptCallBody(request)), role: 'send' });
  try {
    let answer: ConnectorCallTransportResult;
    try {
      answer = await calls.callScript(
        { script: connectorScriptName(spec.provider), tenantId: request.connection.tenantId, hosts: spec.hosts() },
        request,
        undefined,
        call.attachments.map((bytes) => new Response(bytes).body!),
      );
    } catch (e) {
      throw new Error(`the ${spec.provider} connector script did not answer: ${message(e)}`);
    }
    if (answer.status !== 200) {
      const detail = (answer.body as { error?: unknown } | null)?.error;
      throw new Error(`the ${spec.provider} connector script answered HTTP ${answer.status}${typeof detail === 'string' ? `: ${detail}` : ''}`);
    }
    const parsed = connectorCallResponse.safeParse(answer.body);
    if (!parsed.success) throw new Error(`the ${spec.provider} connector script answered something that is not a connector-call response`);
    return parsed.data;
  } finally {
    // The call is over: a nonce it never consumed can no longer be. Best effort: it runs out with its window.
    await closeConnectorNonce(call.state, nonce).catch(() => {});
  }
}

/** What a reconcile placed on a script may land through its door: the operations it may invoke, and how many uploads. */
export interface ConnectorLandingAllowance {
  readonly operations: readonly string[];
  readonly uploads: number;
}

/**
 * §5.1 (docs/rfc/connector-scripts.md, owner decision 2026-12-08): a first-party connector's return calls
 * (`firstPartyReturnDoor`'s `connector`), with each `reconcile` placed on the connector's script where its
 * registration declares one serving `reconcile` and `REMOTE_CONNECTORS` selects it. Off by default twice
 * over: no registration declares that placement yet, and `REMOTE_CONNECTORS` is unset everywhere.
 *
 * Placed on the script only where the call carries its state (`carriedState`, `CONNECTOR_STATE_IN_CALL`),
 * since a hop carries no live state, and, as for a probe or a send (D-81, B16), only where the spec can read
 * its credential binding and the deployed script declares that it enforces a binding carried in the call,
 * which the reconcile then carries. Everything else is served here, through the guard, as it was.
 */
export function placedReconcile<C extends { serve(request: ConnectorScriptCallRequest, io: never): Promise<ConnectorCallResponse>; carriedState?: unknown }>(
  connector: C,
  spec: Pick<ConnectorScriptSpec, 'provider' | 'script' | 'hosts' | 'bindings'>,
  io: {
    env: ConnectorScriptEnv;
    /** The state of the connection a call is made for, where its door is kept. */
    state(connectionId: string, tenantId: string): FirstPartyConnectionState;
    landings: ConnectorLandingAllowance;
    /** How long a door lives, at most {@link CONNECTOR_LANDING_DOOR_MAX_SECONDS}. */
    seconds?: number;
  },
): C {
  const serve = connector.serve.bind(connector) as (request: ConnectorScriptCallRequest, io: { state?: unknown }) => Promise<ConnectorCallResponse>;
  const bindingsOf = spec.bindings;
  return {
    ...connector,
    serve: async (request: ConnectorScriptCallRequest, callIo: { state?: unknown }) => {
      const placed =
        request.role === 'reconcile' &&
        bindingsOf !== undefined &&
        connector.carriedState !== undefined &&
        callIo.state === undefined &&
        runsAsScript(io.env, spec, 'reconcile') &&
        (await scriptEnforcesCarriedBinding(io.env, spec));
      if (!placed) return serve(request, callIo);
      return scriptReconcile(io.env, spec, {
        state: io.state(request.connection.id, request.connection.tenantId),
        // D-81, B16: the credential's binding goes with it, for the script to enforce.
        request: { ...request, credentialBinding: bindingsOf(request.connection.secret) },
        landings: io.landings,
        seconds: Math.min(io.seconds ?? 60, CONNECTOR_LANDING_DOOR_MAX_SECONDS),
      });
    },
  } as C;
}

/**
 * One reconcile on the connector's script (§5.1): a door is opened in the connection's state for this call's
 * one scope and record, the router signs it into the call, and it is closed when the call answers, fails or
 * throws, so a landing after the answer is refused. What the call answers is handed back as a connector
 * served here answers, for the caller to apply its writes.
 */
async function scriptReconcile(
  env: ConnectorScriptEnv,
  spec: Pick<ConnectorScriptSpec, 'provider' | 'hosts'>,
  call: { state: FirstPartyConnectionState; request: Extract<ConnectorScriptCallRequest, { role: 'reconcile' | 'sweep' }>; landings: ConnectorLandingAllowance; seconds: number },
  hopped: readonly string[] = [],
): Promise<ConnectorCallResponse> {
  const calls = env.CONNECTOR_CALLS;
  if (!calls?.callScript) throw new Error(`${spec.provider} reconciles as a script here, and this control plane has no route to it (CONNECTOR_CALLS.callScript)`);
  const id = mintConnectorCallNonce();
  await openLandingDoor(call.state, {
    id,
    // A sweep is one scope's pass: its door names that scope, and its record is the scope itself.
    scopeId: call.request.role === 'sweep' ? call.request.binding.scopeId : call.request.scopeId,
    record: call.request.role === 'sweep' ? call.request.binding.scopeId : call.request.record,
    operations: call.landings.operations,
    uploads: call.landings.uploads,
    until: Date.now() + call.seconds * 1000,
  });
  try {
    let answer: ConnectorCallTransportResult;
    try {
      answer = await calls.callScript(
        { script: connectorScriptName(spec.provider), tenantId: call.request.connection.tenantId, hosts: hostsWith(spec, call.request, hopped), door: { id, seconds: call.seconds } },
        call.request,
      );
    } catch (e) {
      throw new Error(`the ${spec.provider} connector script did not answer: ${message(e)}`);
    }
    if (answer.status !== 200) {
      const detail = (answer.body as { error?: unknown } | null)?.error;
      throw new Error(`the ${spec.provider} connector script answered HTTP ${answer.status}${typeof detail === 'string' ? `: ${detail}` : ''}`);
    }
    const parsed = connectorCallResponse.safeParse(answer.body);
    if (!parsed.success) throw new Error(`the ${spec.provider} connector script answered something that is not a connector-call response`);
    return parsed.data;
  } finally {
    // The call is over: every later landing through its door is refused `closed`. Best effort: it expires anyway.
    await closeLandingDoor(call.state, id).catch(() => {});
  }
}

/**
 * The platform's door for a reconcile's landings (§5.1), behind the router, which verified the token it
 * signed against the dispatch's policy and hands only that. The connection must still be a live one of its
 * tenant whose provider the script serves; then the landing is judged against the door the call opened in
 * that connection's state, and lands in the door's one scope as the connection.
 */
export async function landConnectorScriptLanding(
  deps: {
    /** The live connection `id` of `tenantId` and `provider`, or none. */
    connection(tenantId: string, provider: string, id: string): Promise<{ id: string } | undefined>;
    state(id: string, tenantId: string): FirstPartyConnectionState;
    /** The scope, as the connection. */
    invoke(connectionId: string, tenantId: string, scopeId: string, operation: string, input: unknown): Promise<unknown>;
    /** The scope's attachment surface, as the connection. */
    upload(
      connectionId: string,
      tenantId: string,
      scopeId: string,
      file: { entity: { entityType: string; entityId: string }; filename: string; contentType: string; visibility: 'internal' | 'customer'; body: Uint8Array },
    ): Promise<{ id: string }>;
    now?: () => number;
  },
  rawVerified: unknown,
  landing: unknown,
  bytes?: Uint8Array,
): Promise<ConnectorLandingAnswer> {
  const verified = connectorLandingVerified.safeParse(rawVerified);
  if (!verified.success) return { outcome: 'refused', reason: 'caller' };
  const { script, tenantId, connectionId } = verified.data;
  const provider = scriptProviderOf(script);
  if (provider === null) return { outcome: 'refused', reason: 'caller' };
  const live = await deps.connection(tenantId, provider, connectionId);
  if (live?.id !== connectionId) return { outcome: 'refused', reason: 'caller' };
  return landThroughDoor(
    deps.state(connectionId, tenantId),
    verified.data,
    landing,
    {
      invoke: (scopeId, operation, input) => deps.invoke(connectionId, tenantId, scopeId, operation, input),
      upload: (scopeId, file) => deps.upload(connectionId, tenantId, scopeId, file),
    },
    { ...(deps.now ? { now: deps.now } : {}), ...(bytes ? { bytes } : {}) },
  );
}

/** The first-party provider whose script `script` is, or null for a name no provider's script has. */
function scriptProviderOf(script: string): string | null {
  if (!script.startsWith(CONNECTOR_SCRIPT_PREFIX)) return null;
  const provider = script.slice(CONNECTOR_SCRIPT_PREFIX.length);
  try {
    return connectorScriptName(provider) === script ? provider : null;
  } catch {
    // `connectorScriptName` refuses a provider that is not a first-party one.
    return null;
  }
}

/** Who asks the platform to consume a nonce: the dispatch policy the router set, as the egress worker hands it on. */
const nonceCaller = z
  .object({
    script: z.string().startsWith(CONNECTOR_SCRIPT_PREFIX),
    tenantId: tenantIdSchema,
    connectionId: connectionIdSchema,
  })
  .strict();

/**
 * The platform's door for a connector script's nonce (§5.2), behind the egress worker's
 * `connector.substrat.internal` line: consume the nonce in the state of the ONE connection the router
 * dispatched the script for, never one the script names. The caller must name a live connection of its
 * tenant whose provider the script serves; anything else is refused `caller`, before any state is read.
 */
export async function consumeConnectorScriptNonce(
  deps: {
    /** The live connection `id` of `tenantId` and `provider`, or none. */
    connection(tenantId: string, provider: string, id: string): Promise<{ id: string } | undefined>;
    state(id: string, tenantId: string): FirstPartyConnectionState;
    now?: () => number;
  },
  rawCaller: unknown,
  ask: unknown,
): Promise<ConnectorSendNonceAnswer> {
  const caller = nonceCaller.safeParse(rawCaller);
  if (!caller.success) return { ok: false, reason: 'caller' };
  const provider = scriptProviderOf(caller.data.script);
  if (provider === null) return { ok: false, reason: 'caller' };
  const live = await deps.connection(caller.data.tenantId, provider, caller.data.connectionId);
  if (live?.id !== caller.data.connectionId) return { ok: false, reason: 'caller' };
  return consumeConnectorNonce(deps.state(caller.data.connectionId, caller.data.tenantId), ask, deps.now ? { now: deps.now } : {});
}

/**
 * The `activity` role, in this process, over the contract (#3377, Scrive first): a console's read of
 * one connection that asks the provider (its own archive, or its current state joined onto the
 * connector's records). The platform opens the connection (`openFirstPartyConnection`, which refuses
 * any connection but `row.id`) and sends its credential and the deployment's configuration; the
 * connector's state is handed beside the call, live, because a ledger row may carry what no call
 * carries (Scrive's callback tokens). Nothing is written: an answer with state writes is refused.
 *
 * A read that asks no provider is no call: the caller projects the state itself, with nothing opened.
 * A connection that cannot be opened is `unopened`'s to answer (a live join degrades to that
 * projection); without it, the open's error is the read's. What the connector throws reaches the route
 * as it was thrown. The opened `fetch` records each use as it is made, so the uses the answer reports
 * again are not recorded twice.
 *
 * #3377 (D-73's state half): `carried`, with a spec that names `carriedState`, carries the rows the
 * connector names in the call, as the connector projects them for a read (Scrive's without their
 * callback tokens), instead of handing the state live.
 */
export function placedActivity(
  spec: ConnectorScriptSpec,
  io: { timeoutMs?: number; carried?: true } = {},
): (
  host: ScopeHost,
  row: { id: string; tenantId: string; vertical: string },
  opts: { live: boolean; source: ConnectionActivitySource },
  unopened?: (error: unknown) => Promise<ConnectionActivity>,
) => Promise<ConnectionActivity> {
  return async (host, row, opts, unopened) => {
    let conn: Awaited<ReturnType<typeof openFirstPartyConnection>>;
    try {
      conn = await openFirstPartyConnection(
        host,
        { tenantId: row.tenantId, vertical: row.vertical, provider: spec.provider, connectionId: row.id },
        { fetch: globalFetch, ...(io.timeoutMs !== undefined ? { timeoutMs: io.timeoutMs } : {}), ...(spec.guard ? { guard: spec.guard } : {}) },
      );
    } catch (e) {
      if (unopened) return unopened(e);
      throw e;
    }
    const id = conn.connection.id;
    const secret: Record<string, string> = {};
    for (const [key, value] of Object.entries(conn.secret as Record<string, unknown>)) {
      if (typeof value !== 'string') throw new Error(`the stored credential of connection ${id} holds a non-string value under '${key}'`);
      secret[key] = value;
    }
    const request = (state: ConnectorCallState): ConnectorScriptCallRequest => ({
      role: 'activity',
      provider: spec.provider,
      connection: {
        id,
        tenantId: tenantIdSchema.parse(row.tenantId),
        vertical: row.vertical,
        provider: spec.provider,
        externalAccountRef: conn.connection.externalAccountRef,
        expiresAt: conn.connection.expiresAt === null ? null : instant.parse(conn.connection.expiresAt),
        secret,
      },
      state,
      source: opts.source,
      live: opts.live,
      config: spec.config(),
    });
    // Carried: the rows the connector names ride in the call, as a read's (no lease, and a write refused).
    const response =
      io.carried && spec.carriedState
        ? await withCarriedState(conn.state, spec.carriedState({ role: 'activity' }), (carried) => spec.serve(request(carried), { fetch: conn.fetch, rethrow: true }))
        : await spec.serve(request([]), { fetch: conn.fetch, state: conn.state, rethrow: true });
    if (!response.ok) throw new ConnectorCallFailed(response);
    if (response.state.length > 0) throw new Error(`the ${spec.provider} connector wrote connector state, which an activity read never does`);
    // Handed on unparsed, as an in-process probe is: the route parses it.
    return response.result as ConnectionActivity;
  };
}
