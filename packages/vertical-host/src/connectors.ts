/**
 * Vertical-defined connectors (docs/architecture/vertical-connectors.md §5, §6): the value a
 * vertical defines its connectors with, and the platform's call into them.
 *
 * `defineConnectors` is read twice. `substrat push` imports it for the static half
 * (`declarations()`, plain data, because the CLI cannot import this package), and the worker
 * mounts it on `mountPlatformSurface`, whose `/internal/connector-call` route hands each call to
 * {@link runConnectorCall}. That call is one connection's worth of the platform: the opened
 * credential, the connector's state carried in the request, and a door back into the scope that
 * invokes as the connection principal and nothing else. State writes leave in the response and
 * the platform applies them only when the call succeeded.
 */
import { Hono } from 'hono';
import {
  attachmentRecord,
  candidateFieldsFor,
  connectionProbe,
  credentialBindingsOf,
  matchesOutboundHost,
  substratError,
  toProblem,
  CONNECTION_LEVEL_CONNECTOR_ROLES,
  isConnectionLevelConnectorRole,
  CONNECTOR_CALL_PATH,
  CONNECTOR_PROBE_PATH,
  PROBLEM_CONTENT_TYPE,
  connectorBindResult,
  connectorCallFailureOf,
  connectorCallRequest,
  connectorCallResponse,
  connectorConnectionSweepResult,
  connectorSweepResult,
  verticalConnectorDeclarations,
  verticalConnectorProvider,
  CONNECTOR_CALL_MAX_USES,
  type ConnectionUseOutcomeWire,
  type ConnectorCallRequest,
  type ConnectorCallResponse,
  type DomainEvent,
  type VerticalConnectorDeclaration,
  type VerticalConnectorField,
  type z,
} from '@substrat-run/contracts';
import {
  ConnectorRefusal,
  credentialBoundFetch,
  deadlineFetch,
  globalFetch,
  isConnectorRefusal,
  settleConnectionUse,
  type ConnectionContext,
  type ConnectionSweepContext,
  type ConnectionSweepOutput,
  type ConnectorOptions,
  type ConnectorResponse,
  type FetchLike,
  type OpenedAttachment,
  type ScopeHost,
  type ScopedConnectionContext,
} from '@substrat-run/kernel';
import type { VerticalScopeHost } from './index.js';
import { refuseStatus } from './errors.js';
import { externalInput, externalJson } from './wire.js';

type ProbeNullables = 'accountRef' | 'accountLabel' | 'error';
/** What a probe answers: `{ ok: true }` alone is enough; the three nullables default to null. */
export type ConnectionProbeInput = Omit<z.input<typeof connectionProbe>, ProbeNullables> &
  Partial<Pick<z.input<typeof connectionProbe>, ProbeNullables>>;

const probeAnswer = (result: ConnectionProbeInput) =>
  connectionProbe.parse({ accountRef: null, accountLabel: null, error: null, ...result });

export type ConnectorCallRole = ConnectorCallRequest['role'];

/** One connector a vertical defines (§5.1): its declaration and its code, in one value. */
export interface ConnectorDefinition {
  label: string;
  description: string;
  monogram?: string;
  fields: VerticalConnectorField[];
  /** The connection's standing grants. */
  grants?: string[];
  /** The event types routed to `dispatch()`. */
  events?: string[];
  /** Before the credential is stored: does it work, and for whom? */
  probeCandidate(secret: Readonly<Record<string, string>>, io: { fetch: FetchLike }): Promise<ConnectionProbeInput>;
  /** The live connection. */
  probe(ctx: ConnectionContext): Promise<ConnectionProbeInput>;
  /** Validate and normalise a binding's options before the platform stores them. */
  bind?(ctx: ScopedConnectionContext, options: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** The poll floor, once per bound scope. */
  sweep?(ctx: ScopedConnectionContext): Promise<{ landed?: number; more?: boolean } | void>;
  /**
   * The poll floor for the whole connection in one call (#3376): read the provider once and answer
   * what each bound scope lands; the platform lands it in each scope. Used when the platform sweeps
   * each connection from its own alarm, and `sweep` otherwise, so a connector defining this one
   * defines `sweep` too.
   */
  sweepConnection?(ctx: ConnectionSweepContext): Promise<ConnectionSweepOutput>;
  /** One routed event. */
  dispatch?(ctx: ScopedConnectionContext, event: DomainEvent): Promise<void>;
  /**
   * `'injected'`: the code holds no credential (Track D, #3476). Set by {@link injectedConnector},
   * which is how a connector says it; the platform then sends its calls no secret.
   */
  credential?: 'injected';
  /**
   * With `credential: 'injected'`: `probe` and `sweepConnection` hold no credential either. Set by
   * {@link injectedConnector} from a {@link FullyInjectedConnectorDefinition}.
   */
  injectsConnectionCalls?: true;
  /**
   * With `injectsConnectionCalls`: `probeCandidate` is handed only the fields that are not secret, and
   * names the rest by reference. Set by {@link injectedConnector} from a {@link FullyInjectedConnectorDefinition}.
   */
  injectsCandidate?: true;
}

/** What a connector that holds no credential is handed on a scoped call: the context without `secret`. */
export type InjectedScopedConnectionContext = Omit<ScopedConnectionContext, 'secret'>;

/**
 * A connector whose code needs only injected credentials on its scoped calls (broker RFC §8.5, Track
 * D, #3476; D-64): `bind`, `sweep` and `dispatch` are handed no `secret`. Each secret field declares
 * `injectAs`, and the code names it by reference (`x-substrat-credential`) on a request to a host its
 * `sentTo` admits, for the platform to inject for the call's scope.
 *
 * The connection-level hooks, `probe` and `sweepConnection`, keep the credential unless the definition
 * says `injectsConnectionCalls: true` ({@link FullyInjectedConnectorDefinition}), and `probeCandidate` is
 * handed everything the tenant typed unless it says `injectsCandidate: true` too.
 */
export interface InjectedConnectorDefinition extends Omit<ConnectorDefinition, 'bind' | 'sweep' | 'dispatch' | 'credential' | 'injectsConnectionCalls' | 'injectsCandidate'> {
  injectsConnectionCalls?: undefined;
  injectsCandidate?: undefined;
  bind?(ctx: InjectedScopedConnectionContext, options: Record<string, unknown>): Promise<Record<string, unknown>>;
  sweep?(ctx: InjectedScopedConnectionContext): Promise<{ landed?: number; more?: boolean } | void>;
  dispatch?(ctx: InjectedScopedConnectionContext, event: DomainEvent): Promise<void>;
}

/**
 * An {@link InjectedConnectorDefinition} whose `probe` and `sweepConnection` also name the credential
 * by reference: they are handed a context without `secret`, and the platform injects for the one
 * connection the call was made for. `probeCandidate` is the only hook left that sees a credential, and
 * with `injectsCandidate: true` it does not either: it is handed the fields that are not secret, names
 * the others by reference (with no `account`: the trial is what finds that out), and the platform injects
 * what the tenant typed, for that call alone.
 */
export interface FullyInjectedConnectorDefinition extends Omit<InjectedConnectorDefinition, 'probe' | 'sweepConnection' | 'injectsConnectionCalls' | 'injectsCandidate'> {
  injectsConnectionCalls: true;
  injectsCandidate?: true;
  probe(ctx: Omit<ConnectionContext, 'secret'>): Promise<ConnectionProbeInput>;
  sweepConnection?(ctx: Omit<ConnectionSweepContext, 'secret'>): Promise<ConnectionSweepOutput>;
}

/** The context with its `secret` taken off, whatever a call carried. */
function withoutSecret<T extends { readonly secret: unknown }>(ctx: T): Omit<T, 'secret'> {
  const { secret: _held, ...rest } = ctx;
  return rest;
}

/**
 * Define a connector whose code holds no credential on a scoped call: `credential: 'injected'` on its
 * declaration, so the platform sends its scoped calls none, and `bind`, `sweep` and `dispatch` are
 * handed a context without `secret`; with `injectsConnectionCalls: true`, so are `probe` and
 * `sweepConnection`, and with `injectsCandidate: true` `probeCandidate` is handed no secret field. A push refuses it while a secret field declares no `injectAs`.
 */
export function injectedConnector(def: InjectedConnectorDefinition | FullyInjectedConnectorDefinition): ConnectorDefinition {
  const { bind, sweep, dispatch } = def;
  return {
    ...connectionHooksOf(def),
    credential: 'injected',
    ...(bind ? { bind: (ctx: ScopedConnectionContext, options: Record<string, unknown>) => bind.call(def, withoutSecret(ctx), options) } : {}),
    ...(sweep ? { sweep: (ctx: ScopedConnectionContext) => sweep.call(def, withoutSecret(ctx)) } : {}),
    ...(dispatch ? { dispatch: (ctx: ScopedConnectionContext, event: DomainEvent) => dispatch.call(def, withoutSecret(ctx), event) } : {}),
  };
}

/** Everything but the scoped hooks, with the connection-level ones handed no `secret` where the definition says so. */
function connectionHooksOf(def: InjectedConnectorDefinition | FullyInjectedConnectorDefinition): Omit<ConnectorDefinition, 'bind' | 'sweep' | 'dispatch'> {
  if (!def.injectsConnectionCalls) {
    const { bind: _b, sweep: _s, dispatch: _d, injectsConnectionCalls: _i, injectsCandidate: _c, ...rest } = def;
    return rest;
  }
  const { bind: _b, sweep: _s, dispatch: _d, sweepConnection, ...rest } = def;
  return {
    ...rest,
    probe: (ctx) => def.probe(withoutSecret(ctx)),
    ...(sweepConnection ? { sweepConnection: (ctx: ConnectionSweepContext) => sweepConnection.call(def, withoutSecret(ctx)) } : {}),
  };
}

/** `Symbol.for`, so a second copy of this package in one bundle still recognises the value. */
const BRAND = Symbol.for('@substrat-run/vertical-host/connectors');

export interface VerticalConnectors {
  readonly [BRAND]: true;
  readonly providers: readonly string[];
  /** The static half the push manifest carries, validated. Plain data. */
  declarations(): VerticalConnectorDeclaration[];
  definition(provider: string): ConnectorDefinition | undefined;
}

export function isVerticalConnectors(value: unknown): value is VerticalConnectors {
  return typeof value === 'object' && value !== null && (value as { [BRAND]?: unknown })[BRAND] === true;
}

export function defineConnectors(defs: Record<string, ConnectorDefinition>): VerticalConnectors {
  for (const [provider, def] of Object.entries(defs)) {
    if (!verticalConnectorProvider.safeParse(provider).success) {
      throw new Error(`defineConnectors: '${provider}' is not a namespaced provider — name it <namespace>.<name>, e.g. 'acme.docbox'`);
    }
    if (typeof def.probeCandidate !== 'function' || typeof def.probe !== 'function') {
      throw new Error(`defineConnectors: ${provider} must define probeCandidate and probe — a connection a tenant cannot test is a door that 501s`);
    }
    if (def.sweepConnection && !def.sweep) {
      throw new Error(`defineConnectors: ${provider} defines sweepConnection but no sweep — the platform sweeps per binding until every connection sweeps from its own alarm`);
    }
    const routed = (def.events ?? []).length > 0;
    if (routed && !def.dispatch) {
      throw new Error(`defineConnectors: ${provider} routes events (${def.events!.join(', ')}) but defines no dispatch`);
    }
    if (!routed && def.dispatch) {
      throw new Error(`defineConnectors: ${provider} defines dispatch but routes no events to it`);
    }
  }
  const table = new Map(Object.entries(defs));
  return {
    [BRAND]: true,
    providers: Object.freeze([...table.keys()]),
    declarations() {
      return verticalConnectorDeclarations.parse(
        [...table].map(([provider, d]) => ({
          provider,
          label: d.label,
          description: d.description,
          ...(d.monogram !== undefined ? { monogram: d.monogram } : {}),
          fields: d.fields,
          grants: d.grants ?? [],
          events: d.events ?? [],
          sweeps: typeof d.sweep === 'function',
          // Present only when true, so a manifest without the hook is byte-for-byte the one before it.
          ...(typeof d.sweepConnection === 'function' ? { sweepsConnection: true as const } : {}),
          binds: typeof d.bind === 'function',
          dispatches: typeof d.dispatch === 'function',
          // Present only when set, so a connector that holds its credential declares what it did before.
          ...(d.credential === 'injected' ? { credential: 'injected' as const } : {}),
          ...(d.injectsConnectionCalls ? { injectsConnectionCalls: true as const } : {}),
          ...(d.injectsCandidate ? { injectsCandidate: true as const } : {}),
        })),
      );
    },
    definition: (provider) => table.get(provider),
  };
}

/**
 * Register every routed event of every connector on `host`, for ROUTING ONLY — the CP-less
 * host never runs the handler. The registration is what tells the drain an event is a
 * connector delivery: it becomes a `connector:<provider>` platform intent, and the platform,
 * which holds the credential, dispatches it back through `/internal/connector-call`. The
 * same pattern as `declareScriveConnector` (`connectors/scrive`).
 */
export function declareConnectorEvents(
  host: Pick<ScopeHost, 'registerConnector'>,
  connectors: VerticalConnectors,
  options: { retry?: ConnectorOptions } = {},
): void {
  for (const provider of connectors.providers) {
    for (const eventType of connectors.definition(provider)?.events ?? []) {
      host.registerConnector(
        `${provider}:${eventType}`,
        eventType,
        async () => {
          throw new Error(`${provider}: this host registered the connector for routing only — the platform dispatches it`);
        },
        { ...options.retry, provider },
      );
    }
  }
}

export interface ConnectorCallDeps {
  connectors: VerticalConnectors;
  host: Pick<VerticalScopeHost, 'connectorInvokeLocal' | 'connectorAttachmentUploadLocal' | 'connectorAttachmentOpenLocal'>;
  /** The runtime's fetch (`globalFetch`), which the context bounds and records. */
  fetch: FetchLike;
  /** Per outbound request. Default 30 s, a connector call's usual bound. */
  timeoutMs?: number;
  /** The roles this route serves, and the path named when another is refused. Default: all. */
  allowed?: { roles: readonly ConnectorCallRole[]; path: string };
}

const ERROR_MAX = 600;

function errorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : typeof (e as { message?: unknown })?.message === 'string' ? (e as { message: string }).message : String(e);
  return raw.slice(0, ERROR_MAX) || 'the connector call failed';
}

/**
 * Serve one platform call into a vertical-defined connector (§6.3). Never throws: every failure
 * is an `ok: false` answer, and only a success carries state writes. A failure the connector threw
 * carries its HTTP status and who refused (`connectorCallFailureOf`, #3377); the platform settles a
 * routed event by the status, and does not take the vertical's word for who refused.
 */
export async function runConnectorCall(request: unknown, deps: ConnectorCallDeps): Promise<ConnectorCallResponse> {
  const parsed = connectorCallRequest.safeParse(request);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, refused: true, error: errorText(`not a connector call: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim()), uses: [] };
  }
  const req = parsed.data;
  if (deps.allowed && !deps.allowed.roles.includes(req.role)) {
    return { ok: false, refused: true, error: `${req.role} is not served on ${deps.allowed.path}`, uses: [] };
  }
  const def = deps.connectors.definition(req.provider);
  if (!def) return { ok: false, refused: true, error: `this version declares no connector ${req.provider}`, uses: [] };

  const uses: ConnectionUseOutcomeWire[] = [];
  const record = (u: ConnectionUseOutcomeWire): void => {
    uses.push(u.ok ? u : { ...u, error: u.error.slice(0, ERROR_MAX) });
    if (uses.length > CONNECTOR_CALL_MAX_USES) uses.shift();
  };
  const bounded = deadlineFetch(deps.fetch, deps.timeoutMs ?? 30_000);
  // D-81: a request carrying a secret field's value goes only where that field's `sentTo` admits.
  // A refusal throws a `ConnectorRefusal` before anything is sent, and is recorded below as a
  // failed use of the connection. A field this version declared no host for is not watched: a push
  // refuses one, and a version pushed before the binding keeps working as it did.
  const guarded = credentialBoundFetch(bounded, {
    provider: req.provider,
    secret: req.role === 'probe-candidate' ? req.secret : req.connection.secret,
    bindings: credentialBindingsOf(def.fields),
  });
  const fetch: FetchLike = async (input, init) => {
    const started = Date.now();
    try {
      const response = await guarded(input, init);
      record(settleConnectionUse(req.provider, Math.max(0, Date.now() - started), { response }));
      return response;
    } catch (error) {
      record(settleConnectionUse(req.provider, Math.max(0, Date.now() - started), { error }));
      throw error;
    }
  };

  const store = new Map<string, unknown>('state' in req ? req.state.map((e) => [e.key, e.value]) : []);
  const writes = new Map<string, unknown>();

  try {
    const result = await runRole(req, def, deps, fetch, store, writes);
    const answer = connectorCallResponse.safeParse({
      ok: true,
      result,
      state: [...writes].map(([key, value]) => ({ key, value })),
      uses,
    });
    if (answer.success) return answer.data;
    return { ok: false, refused: false, error: errorText(`connector state writes exceed the call's limits: ${answer.error.issues[0]?.message ?? ''}`), uses };
  } catch (e) {
    // #3377: what the platform reads off a throw (the status, who refused), read by its own rules.
    return { ok: false, refused: isConnectorRefusal(e), error: errorText(e), uses, ...connectorCallFailureOf(e) };
  }
}

async function runRole(
  req: ConnectorCallRequest,
  def: ConnectorDefinition,
  deps: ConnectorCallDeps,
  fetch: FetchLike,
  store: Map<string, unknown>,
  writes: Map<string, unknown>,
): Promise<unknown> {
  // Filtered here too, whatever the call carried: a hook that says it holds no secret is handed none.
  if (req.role === 'probe-candidate') return probeAnswer(await def.probeCandidate(candidateFieldsFor(def, req.secret), { fetch }));

  const { secret, ...connection } = req.connection;
  const base: ConnectionContext = {
    connection,
    secret,
    fetch,
    state: {
      get: async (key) => store.get(key),
      put: async (key, value) => {
        if (value === null || value === undefined) {
          store.delete(key);
          writes.set(key, null);
        } else {
          store.set(key, value);
          writes.set(key, value);
        }
      },
      list: async (prefix = '') => [...store].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    },
  };
  if (req.role === 'probe') return probeAnswer(await def.probe(base));
  // #3377: the console's provider-reaching activity read. A first-party connector answers it; a
  // vertical-defined connector declares no such read, and the platform asks it none.
  if (req.role === 'activity') throw new ConnectorRefusal(`${req.provider}: a namespaced connector answers no activity read`);
  // #3377: a return path landing where the connector's own records say. A vertical-defined connector
  // lands through its bindings alone, and the platform asks it no reconcile.
  if (req.role === 'reconcile') throw new ConnectorRefusal(`${req.provider}: a namespaced connector answers no reconcile call`);
  // #3377: a message sent as the connection, through the platform's email relay. A vertical sends
  // through the relay, and the platform asks a vertical-defined connector to send none.
  if (req.role === 'send') throw new ConnectorRefusal(`${req.provider}: a namespaced connector answers no send call`);
  if (req.role === 'sweep-connection') {
    if (!def.sweepConnection) throw new ConnectorRefusal(`${req.provider}: this connector defines no sweepConnection`);
    const out = await def.sweepConnection({
      ...base,
      bindings: req.bindings.map((b) => ({ scopeId: b.scopeId, operation: b.operation, options: b.options })),
    });
    return connectorConnectionSweepResult.parse({
      scopes: (out?.scopes ?? []).map((s) => ({
        scopeId: s.scopeId,
        land: s.land,
        state: Object.entries(s.state ?? {}).map(([key, value]) => ({ key, value: value === undefined ? null : value })),
      })),
      more: out?.more ?? false,
    });
  }

  const scopeId = req.role === 'sweep' ? req.binding.scopeId : req.scopeId;
  const binding = req.role === 'bind' ? null : req.binding;
  const eventId = req.role === 'dispatch' ? req.event.id : undefined;
  const { id, tenantId } = connection;
  const invoke = async <O>(operation: string, input?: unknown): Promise<O> =>
    (await deps.host.connectorInvokeLocal(id, tenantId, scopeId, operation, externalInput(input))) as O;
  const operation = binding?.operation ?? null;
  const ctx: ScopedConnectionContext = {
    ...base,
    scope: { tenantId, scopeId, operation, options: binding?.options ?? (req.role === 'bind' ? req.options : {}) },
    land: async <O>(input: unknown) => {
      if (operation === null) throw new ConnectorRefusal(`${req.provider}: scope ${scopeId} has no binding, so there is no landing operation`);
      return invoke<O>(operation, input);
    },
    invoke,
    attachments: {
      upload: async (input) => attachmentRecord.parse(await deps.host.connectorAttachmentUploadLocal(id, tenantId, scopeId, input)),
      open: async (attachmentId): Promise<OpenedAttachment | null> => {
        const opened = await deps.host.connectorAttachmentOpenLocal(id, tenantId, scopeId, attachmentId, eventId);
        return opened && { ...opened, record: attachmentRecord.parse(opened.record) };
      },
    },
  };

  switch (req.role) {
    case 'bind':
      if (def.bind) return connectorBindResult.parse({ options: await def.bind(ctx, req.options) });
      if (Object.keys(req.options).length > 0) throw new ConnectorRefusal(`${req.provider}: this connector takes no binding options`);
      return { options: {} };
    case 'sweep': {
      if (!def.sweep) throw new ConnectorRefusal(`${req.provider}: this connector defines no sweep`);
      const r = await def.sweep(ctx);
      return connectorSweepResult.parse({ landed: r?.landed ?? 0, more: r?.more ?? false });
    }
    case 'dispatch':
      if (!def.dispatch) throw new ConnectorRefusal(`${req.provider}: this connector defines no dispatch`);
      await def.dispatch(ctx, req.event);
      return null;
  }
}

/** What {@link mountConnectorCalls} serves the two routes with. */
export interface ConnectorCallsMount<Env> {
  /** Absent: both routes answer 501, as a deployment that mounted no connectors does. */
  connectors: VerticalConnectors | undefined;
  hostFor: (env: Env) => ConnectorCallDeps['host'];
  /**
   * The `fetch` a call's connector is handed. Default `globalFetch`: hosted, the egress worker
   * the router dispatched the call under holds it to the version's declared `outbound`. A local
   * run has no egress worker, so {@link localConnectorCalls} passes one held here instead.
   */
  fetchFor?: (env: Env) => FetchLike;
}

/**
 * The two routes the platform calls a vertical-defined connector through (§6.3): the
 * connection-level roles (the probes and a whole connection's sweep, #3376) on
 * `/internal/connector-probe`, the scoped roles on `/internal/connector-call`, each serving only
 * its own. `mountPlatformSurface` mounts them behind its platform gate; {@link localConnectorCalls}
 * mounts the same routes for a local run, so a call made on a laptop meets the code a hosted one
 * meets.
 */
export function mountConnectorCalls<Env extends object>(app: Hono<{ Bindings: Env }>, deps: ConnectorCallsMount<Env>): void {
  for (const [path, roles] of [
    [CONNECTOR_PROBE_PATH, CONNECTION_LEVEL_CONNECTOR_ROLES],
    [CONNECTOR_CALL_PATH, ['bind', 'sweep', 'dispatch']],
  ] as const) {
    app.post(path, async (c) => {
      const { connectors } = deps;
      if (!connectors) return refuseStatus(c, 501, 'this deployment declares no connectors — redeploy it with connectors mounted');
      const answer = await runConnectorCall(await c.req.json(), {
        connectors,
        host: deps.hostFor(c.env),
        fetch: deps.fetchFor?.(c.env) ?? globalFetch,
        allowed: { roles, path },
      });
      return externalJson(c, answer);
    });
  }
}

/** The header the egress worker marks its own refusal with, so it reads apart from a destination's 403 (#2192). */
export const EGRESS_HEADER = 'x-substrat-egress';

/** The outbound policy a call is dispatched under: the hosts the version declares, and whose they are. */
export interface OutboundHold {
  /** The version's declared `outbound` (package.json `substrat.outbound`). Empty: every host is refused. */
  hosts: readonly string[];
  /** The vertical's slug, named in the refusal as the egress worker names it. */
  slug: string | null;
}

/**
 * `fetch`, held to a declared outbound surface the way the egress worker holds a dispatched
 * vertical (`apps/vertical-egress`, D-46): a host `matchesOutboundHost` admits is sent; any other
 * is answered, without being sent, with the egress worker's own refusal — a 403 `forbidden`
 * problem marked `x-substrat-egress: refused`, carrying `error`, `host` and `vertical`. The
 * matcher is the one the egress worker enforces with, so allowed means the same thing here.
 *
 * What it does not hold: the platform's own hosts, the relay and peer calls, which the egress
 * worker passes before it reads the policy. A connector calls a provider, so none is reached.
 */
export function heldToOutbound(fetch: FetchLike, hold: OutboundHold): FetchLike {
  return async (input, init) => {
    // A URL that does not parse cannot be sent: the runtime's fetch throws before any egress.
    const hostname = new URL(input).hostname.toLowerCase();
    if (matchesOutboundHost(hostname, hold.hosts)) return fetch(input, init);
    const detail =
      `'${hostname}' is not in this app's declared outbound surface. ` +
      `Add it to package.json substrat.outbound (e.g. ["${hostname}"]); hosted, the egress worker ` +
      'refuses this request the same way (self-serve-deploy.md §4.2, #303).';
    const body = { ...toProblem(substratError('forbidden', detail)), error: 'outbound refused', host: hostname, vertical: hold.slug };
    return new Response(JSON.stringify(body), {
      status: 403,
      headers: { 'content-type': PROBLEM_CONTENT_TYPE, [EGRESS_HEADER]: 'refused' },
    }) as unknown as ConnectorResponse;
  };
}

/** The connection doors of a node scope host, as the kernel names them. */
export type ConnectorDoorHost = Pick<ScopeHost, 'getConnectorScope' | 'getConnectorAttachments'>;

/**
 * The far end of a connector call on a host that is not a Durable Object (the SQLite host a dev
 * server runs on): the three doors a call reaches back through, over the kernel's connection
 * doors. `getConnectorScope` and `getConnectorAttachments` admit only a scope of the connection's
 * tenant running its vertical, and check every operation and attachment against the
 * `connection:<id>` grants, as the Durable Object's `connectorInvokeLocal` does.
 */
export function connectorDoorOf(host: ConnectorDoorHost): ConnectorCallDeps['host'] {
  return {
    connectorInvokeLocal: async (connectionId, _tenantId, scopeId, operation, input) =>
      (await host.getConnectorScope(connectionId, scopeId)).invoke(operation, input),
    connectorAttachmentUploadLocal: async (connectionId, _tenantId, scopeId, upload) =>
      (await host.getConnectorAttachments(connectionId, scopeId)).upload(upload),
    connectorAttachmentOpenLocal: async (connectionId, _tenantId, scopeId, attachmentId, eventId) =>
      (await host.getConnectorAttachments(connectionId, scopeId, eventId === undefined ? undefined : { eventId })).open(attachmentId),
  };
}

/** Where a call goes and the policy it runs under: the fields of the platform's call target a local run reads. */
export interface LocalConnectorTarget {
  slug: string;
  hosts: readonly string[];
  /** The tenant the call is for, as the platform's target carries it: read only by {@link LocalConnectorCallsOptions.fetchFor}. */
  tenantId?: string;
  /** The scope a scoped call is for, `null` for a connection-level one: read only by {@link LocalConnectorCallsOptions.fetchFor}. */
  scopeId?: string | null;
}

export interface LocalConnectorCallsOptions {
  connectors: VerticalConnectors;
  /** The doors the call reaches back through: {@link connectorDoorOf} over the dev server's host. */
  host: ConnectorCallDeps['host'];
  /** What an admitted request is sent on. Default `globalFetch`. */
  fetch?: FetchLike;
  /**
   * What one call's admitted requests are sent on, chosen by its target: a recording per (tenant,
   * app, scope), say (`devConnectorProfiles(...).networkFor` in `@substrat-run/adapter-sqlite`).
   * Held to the declared hosts as `fetch` is. Opt-in, and not with `fetch`: absent, every call is
   * sent on `fetch`, as before.
   */
  fetchFor?: (target: LocalConnectorTarget) => FetchLike;
}

/** One call, as the platform's transport makes it: the target, the request, and the HTTP answer. */
export type LocalConnectorCall = (target: LocalConnectorTarget, request: ConnectorCallRequest) => Promise<{ status: number; body: unknown }>;

/**
 * The transport a local run calls a vertical's connector with (#3379): the platform's
 * `VerticalConnectorDeps.call`, made without a router. The request is serialised and posted to the
 * routes {@link mountConnectorCalls} mounts — the role picks the path as the router picks it — and
 * the connector's `fetch` is held to the target's declared hosts ({@link heldToOutbound}), as the
 * egress worker the router dispatches under would hold it. The answer is read back off the wire.
 */
export function localConnectorCalls(options: LocalConnectorCallsOptions): LocalConnectorCall {
  type LocalEnv = { fetch: FetchLike };
  const app = new Hono<{ Bindings: LocalEnv }>();
  mountConnectorCalls(app, { connectors: options.connectors, hostFor: () => options.host, fetchFor: (env) => env.fetch });
  if (options.fetch && options.fetchFor) throw new Error('localConnectorCalls: give `fetch` or `fetchFor`, not both — one network decides where a request goes');
  const network = options.fetch ?? globalFetch;
  return async (target, request) => {
    const path = isConnectionLevelConnectorRole(request.role) ? CONNECTOR_PROBE_PATH : CONNECTOR_CALL_PATH;
    const sent = options.fetchFor ? options.fetchFor(target) : network;
    const env: LocalEnv = { fetch: heldToOutbound(sent, { hosts: target.hosts, slug: target.slug }) };
    const response = await app.request(
      path,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) },
      env,
    );
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON: the platform reads it as an answer that is not a connector-call response.
    }
    return { status: response.status, body };
  };
}
