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
  credentialForCode,
  connectionProbe,
  credentialBindingsOf,
  matchesOutboundHost,
  undeclaredOutboundRefusal,
  EGRESS_HEADER,
  CONNECTION_LEVEL_CONNECTOR_ROLES,
  isConnectionLevelConnectorRole,
  CONNECTOR_CALL_PATH,
  CONNECTOR_PROBE_PATH,
  connectorBindResult,
  SOURCE_BINDING_LABEL_MAX,
  connectorCallFailureOf,
  connectorCallRequest,
  connectorCallResponse,
  connectorConnectionSweepResult,
  connectorSweepEveryMinutes,
  connectorSweepResult,
  sourcePresignAnswer,
  type ProviderUploadLimits,
  type SourcePresignSigning,
  sourcePresignSampleAnswer,
  sourceProcessAnswer,
  type SourcePresignAnswer,
  type SourcePresignRequest,
  type SourceProcessAnswer,
  type SourceProcessRequest,
  verticalConnectorDeclarations,
  verticalConnectorProvider,
  CONNECTOR_CALL_MAX_USES,
  type ConnectionUseOutcomeWire,
  type ConnectorCallRequest,
  type ConnectorOAuth,
  type ConnectorCallResponse,
  type ConnectorWebhookDelivery,
  type ConnectorWebhookScheme,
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
  connectorPersonWaitOf,
  isConnectorRefusal,
  isSizedByteStream,
  recordedConnectorFetch,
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
import { valueOf } from './routes-wire.js';
import type { ConnectorFacetHandle, ConnectorFacetSend, ConnectorFacetTarget } from './connector-facet.js';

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
  /**
   * #4315: what a person reads as where a binding points ("the folder"), in this connector's own words, from
   * the options `bind` normalised. The platform shows it on its own pages (the upload choice); without it they
   * show the options themselves. Plain text, at most 200 characters (longer is cut). No call, no secret.
   */
  bindLabel?(options: Readonly<Record<string, unknown>>): string | undefined;
  /** The poll floor, once per bound scope. */
  sweep?(ctx: ScopedConnectionContext): Promise<{ landed?: number; more?: boolean } | void>;
  /**
   * The poll floor for the whole connection in one call (#3376): read the provider once and answer
   * what each bound scope lands; the platform lands it in each scope. Used on every sweep once the
   * app's serving version defines it, with the connection's own state, which starts empty. `sweep`
   * still runs for a scope that runs other code than the serving version (an install on an earlier
   * major), for a connection a named environment owns, and for one with more than 100 bindings, so a
   * connector defining this one defines `sweep` too.
   */
  sweepConnection?(ctx: ConnectionSweepContext): Promise<ConnectionSweepOutput>;
  /**
   * How often the platform sweeps the connection, in whole minutes from 15 to 1440 (a day); without it, at the
   * platform's own cadence. The interval runs after a sweep that went well and answered no `more: true`. A
   * failed one is tried again at the platform's cadence, and a new binding, credential, grant or version of the
   * app is swept at the next pass whatever is left of the interval.
   */
  sweepEveryMinutes?: number;
  /** One routed event. */
  dispatch?(ctx: ScopedConnectionContext, event: DomainEvent): Promise<void>;
  /**
   * #4315: sign a short-lived read link for one item at the customer's own storage, for a person whose
   * read the platform has already proven. Signing needs no network, so the hook is handed the
   * connection, its credential and the scope, and nothing it could call. `resolved` is the bucket and
   * the key the link reads; the platform refuses a link outside the binding's folder, or one that is
   * not a plain read of exactly that key, before anyone sees it (`judgeSourceReadLink`).
   */
  presign?: SourcePresignDefinition;
  /**
   * #4315 §4.11: work on one item of a binding for the app's server: text for search, a thumbnail, a
   * preview. The app's operation mints a proof with `audience: 'process'`, its host code calls
   * `processSourceItem`, and the platform asks this hook for one of the declared `tasks`. It reads the
   * item as a sweep does (`fetch`, the typed host admitted), and answers the item it read (`resolved`)
   * and the inputs to land. It lands nothing itself: the platform lands `land` through the binding's
   * operation, as the connection, once `resolved` is judged inside the binding's folder.
   */
  process?: SourceProcessDefinition;
  /**
   * #4315: uploads straight to the customer's storage (§5.1), each step made and signed by the platform
   * as the connection after it redeemed a person's proof, with the key fields `presign.signing` names (§18).
   * Declared beside `presign`, whose scheme the links follow: the platform plans within `limits`, builds
   * every key itself, and judges every link and every resolution before anyone sees it. `conditionalCreate` says the provider honours
   * `If-None-Match: *` on PutObject and CompleteMultipartUpload; `false` leaves a window, which the
   * connection's page states.
   */
  upload?: SourceUploadDefinition;
  /**
   * `'injected'`: the code holds no credential at all (Track D, #3476). Set by {@link injectedConnector},
   * which is how a connector says it; a push then refuses a secret field without `injectAs`.
   */
  credential?: 'injected';
  /** @deprecated Accepted and without effect: a field with `injectAs` is never handed to any hook. */
  injectsConnectionCalls?: true;
  /**
   * #4806: the platform runs this connector's consent round and refreshes its token, and injects the
   * access token as `accessField` (`connector-oauth.ts` in contracts). Only on a connector that holds no
   * credential ({@link injectedConnector}); the token never reaches any hook.
   */
  oauth?: ConnectorOAuth;
  /**
   * #4315: `'app-scope'` says the app connects this provider from inside itself, one connection per
   * scope. The dashboard then lists the connections of the app's scopes instead of offering a Connect
   * of its own. Display only: nothing about permissions or routing changes.
   */
  connect?: 'app-scope';
  /**
   * D-91: hand every hook but `probeCandidate` a `ctx.sessionKey`, to seal a session of the connector's own
   * with. For a connector whose password is injected, which holds nothing else to seal it with.
   */
  sessionKey?: true;
  /**
   * #4806: the provider calls back, and the platform verifies it. `scheme` is how the provider signs,
   * `secretField` the credential field the signing secret is typed into: secret, required and sent
   * nowhere (`sentTo: { hosts: [] }`). The platform reads that field, verifies the call, refuses a stale
   * or repeated one and answers the provider; `handle` is then called with the verified delivery and
   * every binding on the serving script, and answers what each scope lands, as `sweepConnection` does.
   * Its code never sees the signing secret, and it writes no state (`ctx.state.put` refuses): the sweep
   * stays the poll floor and keeps the cursors.
   */
  webhook?: ConnectorWebhookDefinition;
}

/** #4806: how a connector's provider calls back, declared (`scheme`, `secretField`) and run (`handle`). */
export interface ConnectorWebhookDefinition {
  scheme: ConnectorWebhookScheme;
  secretField: string;
  handle(ctx: ConnectionSweepContext, delivery: ConnectorWebhookDelivery): Promise<ConnectionSweepOutput | void>;
}

/** #4315: what a connector's `presign.sign` is handed: no `fetch`, no landing, no invoke. */
export type SourcePresignContext = Pick<ScopedConnectionContext, 'connection' | 'secret' | 'scope'>;

/** #4315 §4.9: what a connector's `presign.sample` is handed: `fetch` to list the folder, and no landing, invoke or state. */
export type SourcePresignSampleContext = Pick<ScopedConnectionContext, 'connection' | 'secret' | 'scope' | 'fetch'>;

/** #4315: how a connector signs read links, declared (`scheme`, `urlStyle`) and run (`sign`). */
export interface SourcePresignDefinition {
  scheme: 's3-sigv4';
  /** How the link names the bucket: in the path, or as the host's first label. The platform judges the link by it. */
  urlStyle: 'path' | 'virtual-hosted';
  /**
   * #4315 §18: which credential fields are the scheme's key, for the platform's own signer. The key
   * fields declare `injectAs: { as: 'sigv4' }`, so no hook is handed them. Today the platform signs
   * uploads with it, and `upload` needs it; read links are still signed by `sign`.
   */
  signing?: SourcePresignSigning;
  sign(ctx: SourcePresignContext, request: SourcePresignRequest): Promise<SourcePresignAnswer>;
  /**
   * The id of one file under the binding's root, or `null` when it holds none: the platform's header
   * check (§4.9) signs it with its own values and reads one byte, to learn whether the customer's server
   * honours the response headers a link binds. For S3, a `ListObjectsV2` of the root with `max-keys`
   * small, skipping folder markers. Until it answers a file and the check passes, no browser link is
   * issued for the connection.
   */
  sample(ctx: SourcePresignSampleContext): Promise<string | null>;
}

/** #4315 §4.11: what a connector's `process.run` is handed: `fetch` and the scope, and no landing, invoke or state. */
export type SourceProcessContext = Pick<ScopedConnectionContext, 'connection' | 'secret' | 'scope' | 'fetch'>;

/** #4315 §4.11: the tasks a connector's `process` role answers (declared), and the code that runs one. */
export interface SourceProcessDefinition {
  /** The task names the platform may ask for, such as `extract-text` or `thumbnail`. */
  tasks: string[];
  run(ctx: SourceProcessContext, request: SourceProcessRequest): Promise<SourceProcessAnswer>;
}

/**
 * #4315 (`docs/rfc/source-item-presign.md` §11 Q2, §17): how a connector takes uploads to its provider.
 * It is a declaration and no code: the platform signs every link and makes every provider call itself,
 * as the connection, with the key fields `presign.signing` names, which declare `injectAs: { as: 'sigv4' }` and
 * so reach no hook. A connector that would answer upload steps in its own code is refused: a forged or
 * leaked write link would plant a file in the customer's storage, and only the platform's signer binds
 * each link to one key, one method and one length.
 */
export interface SourceUploadDefinition {
  limits: ProviderUploadLimits;
  conditionalCreate: boolean;
}

/** The hooks an upload had before the platform signed it (§17); any of them on a definition is refused. */
const UPLOAD_HOOKS = ['start', 'parts', 'status', 'complete', 'abort'] as const;

/** What a connector that holds no credential is handed on a scoped call: the context without `secret`. */
export type InjectedScopedConnectionContext = Omit<ScopedConnectionContext, 'secret'>;

/**
 * A connector whose code needs only injected credentials (broker RFC §8.5, Track D, #3476; D-64): no
 * hook is handed a `secret`. Each secret field declares `injectAs`, and the code names it by reference
 * (`x-substrat-credential`) on a request to a host its `sentTo` admits, for the platform to inject for
 * the scope or the connection the call is made for. `probeCandidate` is handed the typed fields that are
 * not injected, and names the others by reference with no `account`, which is what the trial finds out.
 *
 * A connector that has some fields injected and holds others is an ordinary {@link ConnectorDefinition}:
 * its `secret` carries the fields that declare no `injectAs`.
 */
export interface InjectedConnectorDefinition
  extends Omit<ConnectorDefinition, 'probe' | 'bind' | 'sweep' | 'sweepConnection' | 'dispatch' | 'credential' | 'presign' | 'process' | 'webhook' | 'upload'> {
  webhook?: Omit<ConnectorWebhookDefinition, 'handle'> & {
    handle(ctx: Omit<ConnectionSweepContext, 'secret'>, delivery: ConnectorWebhookDelivery): Promise<ConnectionSweepOutput | void>;
  };
  probe(ctx: Omit<ConnectionContext, 'secret'>): Promise<ConnectionProbeInput>;
  bind?(ctx: InjectedScopedConnectionContext, options: Record<string, unknown>): Promise<Record<string, unknown>>;
  sweep?(ctx: InjectedScopedConnectionContext): Promise<{ landed?: number; more?: boolean } | void>;
  sweepConnection?(ctx: Omit<ConnectionSweepContext, 'secret'>): Promise<ConnectionSweepOutput>;
  dispatch?(ctx: InjectedScopedConnectionContext, event: DomainEvent): Promise<void>;
  process?: { tasks: string[]; run(ctx: Omit<SourceProcessContext, 'secret'>, request: SourceProcessRequest): Promise<SourceProcessAnswer> };
}

/** @deprecated {@link InjectedConnectorDefinition} says the same. */
export type FullyInjectedConnectorDefinition = InjectedConnectorDefinition;

/** The context with its `secret` taken off, whatever a call carried. */
function withoutSecret<T extends { readonly secret: unknown }>(ctx: T): Omit<T, 'secret'> {
  const { secret: _held, ...rest } = ctx;
  return rest;
}

/**
 * Define a connector whose code holds no credential: `credential: 'injected'` on its declaration, and
 * every hook handed a context without `secret`. A push refuses it while a secret field declares no
 * `injectAs`.
 */
export function injectedConnector(def: InjectedConnectorDefinition): ConnectorDefinition {
  const { bind, sweep, sweepConnection, dispatch, process, webhook, ...rest } = def;
  return {
    ...rest,
    ...(webhook
      ? { webhook: { scheme: webhook.scheme, secretField: webhook.secretField, handle: (ctx: ConnectionSweepContext, delivery: ConnectorWebhookDelivery) => webhook.handle(withoutSecret(ctx), delivery) } }
      : {}),
    credential: 'injected',
    probe: (ctx) => def.probe(withoutSecret(ctx)),
    ...(bind ? { bind: (ctx: ScopedConnectionContext, options: Record<string, unknown>) => bind.call(def, withoutSecret(ctx), options) } : {}),
    ...(sweep ? { sweep: (ctx: ScopedConnectionContext) => sweep.call(def, withoutSecret(ctx)) } : {}),
    ...(sweepConnection ? { sweepConnection: (ctx: ConnectionSweepContext) => sweepConnection.call(def, withoutSecret(ctx)) } : {}),
    ...(dispatch ? { dispatch: (ctx: ScopedConnectionContext, event: DomainEvent) => dispatch.call(def, withoutSecret(ctx), event) } : {}),
    ...(process ? { process: { tasks: process.tasks, run: (ctx: SourceProcessContext, request: SourceProcessRequest) => process.run(withoutSecret(ctx), request) } } : {}),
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
      throw new Error(`defineConnectors: ${provider} defines sweepConnection but no sweep — the platform still sweeps one binding at a time for an install on an earlier major, a named environment's own connection, and a connection with more than 100 bindings`);
    }
    if (def.sweepEveryMinutes !== undefined) {
      const every = connectorSweepEveryMinutes.safeParse(def.sweepEveryMinutes);
      if (!every.success) throw new Error(`defineConnectors: ${provider}: ${every.error.issues[0]!.message}`);
      if (!def.sweep) throw new Error(`defineConnectors: ${provider}: sweepEveryMinutes says how often sweep runs, and this connector defines no sweep`);
    }
    const routed = (def.events ?? []).length > 0;
    if (routed && !def.dispatch) {
      throw new Error(`defineConnectors: ${provider} routes events (${def.events!.join(', ')}) but defines no dispatch`);
    }
    if (!routed && def.dispatch) {
      throw new Error(`defineConnectors: ${provider} defines dispatch but routes no events to it`);
    }
    if (def.webhook && typeof def.webhook.handle !== 'function') {
      throw new Error(`defineConnectors: ${provider} declares a webhook but no handle for its deliveries`);
    }
    // #4315: a link is signed with the credential, so a connector that holds none cannot sign one.
    if (def.presign && def.credential === 'injected') {
      throw new Error(`defineConnectors: ${provider} holds no credential (injected), so it cannot sign read links`);
    }
    // #4315: an upload's links are signed by the presign scheme, and judged by its rules.
    if (def.upload && !def.presign) {
      throw new Error(`defineConnectors: ${provider} defines upload but no presign — its links are signed by the presign scheme`);
    }
    // #4315 §18: the platform signs uploads, with the presign scheme's key fields; a connector supplies no upload code.
    const hooks = def.upload ? UPLOAD_HOOKS.filter((h) => h in (def.upload as object)) : [];
    if (hooks.length > 0) {
      throw new Error(
        `defineConnectors: ${provider} defines upload code (${hooks.join(', ')}); an upload is signed by the platform, so name the key's fields in presign.signing and drop the code`,
      );
    }
    if (def.upload && !def.presign?.signing) {
      throw new Error(`defineConnectors: ${provider} defines upload, and presign names no signing key: the platform signs every upload with the key fields presign.signing names`);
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
          ...(d.sweepEveryMinutes !== undefined ? { sweepEveryMinutes: d.sweepEveryMinutes } : {}),
          binds: typeof d.bind === 'function',
          dispatches: typeof d.dispatch === 'function',
          // Present only when set, so a connector that holds its credential declares what it did before.
          ...(d.credential === 'injected' ? { credential: 'injected' as const } : {}),
          ...(d.injectsConnectionCalls ? { injectsConnectionCalls: true as const } : {}),
          // #4315: present only when the connector signs read links.
          ...(d.presign ? { presign: { scheme: d.presign.scheme, urlStyle: d.presign.urlStyle, ...(d.presign.signing ? { signing: d.presign.signing } : {}) } } : {}),
          // #4806: present only when the platform connects it by OAuth.
          ...(d.oauth ? { oauth: d.oauth } : {}),
          // #4315 §4.11: present only when the connector processes items.
          ...(d.process ? { process: { tasks: d.process.tasks } } : {}),
          // #4315: present only when the connector answers uploads.
          ...(d.upload ? { upload: { limits: d.upload.limits, conditionalCreate: d.upload.conditionalCreate } } : {}),
          // #4806: present only when the provider calls back.
          ...(d.webhook ? { webhook: { scheme: d.webhook.scheme, secretField: d.webhook.secretField } } : {}),
          // #4315: present only when the app connects the provider from inside, per scope.
          ...(d.connect === 'app-scope' ? { connect: 'app-scope' as const } : {}),
          ...(d.sessionKey ? { sessionKey: true as const } : {}),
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
 * The platform's own refusal of a connector's request, in words (#4846), or null for any other answer:
 * the egress worker's 403, which it alone marks. It reads like the provider's 403, so without this a
 * tenant is told their credential is wrong when nothing was sent. Reads a copy: the connector is handed
 * the answer whole.
 */
async function egressRefusalOf(provider: string, input: string, response: ConnectorResponse): Promise<string | null> {
  const r = response as ConnectorResponse & { headers?: { get(name: string): string | null }; clone?(): ConnectorResponse };
  // 403 for a host it may not call, 429 for one it has called too often (D-91).
  if ((r.status !== 403 && r.status !== 429) || r.headers?.get(EGRESS_HEADER) !== 'refused') return null;
  // The refusal's own `host`: after a redirect it is not the one the connector asked for.
  const problem = ((await r.clone?.().json().catch(() => null)) ?? {}) as { host?: unknown; detail?: unknown };
  const host = typeof problem.host === 'string' ? problem.host : new URL(input).hostname;
  return errorText(
    new Error(
      `the platform refused this app's request to '${host}' before it was sent, so ${provider} never saw it` +
        (typeof problem.detail === 'string' ? `: ${problem.detail}` : ''),
    ),
  );
}

/** The platform's call as it came in, or the refusal of one that is malformed or not served on its path. */
export function readConnectorCall(
  request: unknown,
  allowed?: ConnectorCallDeps['allowed'],
): { request: ConnectorCallRequest } | { refused: ConnectorCallResponse } {
  const parsed = connectorCallRequest.safeParse(request);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      refused: { ok: false, refused: true, error: errorText(`not a connector call: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim()), uses: [] },
    };
  }
  if (allowed && !allowed.roles.includes(parsed.data.role)) {
    return { refused: { ok: false, refused: true, error: `${parsed.data.role} is not served on ${allowed.path}`, uses: [] } };
  }
  return { request: parsed.data };
}

/**
 * Serve one platform call into a vertical-defined connector (§6.3). Never throws: every failure
 * is an `ok: false` answer, and only a success carries state writes. A failure the connector threw
 * carries its HTTP status and who refused (`connectorCallFailureOf`, #3377); the platform settles a
 * routed event by the status, and does not take the vertical's word for who refused.
 *
 * A call that fails on the platform's own egress refusal says so (#4846), whatever the connector made of
 * the 403: the provider never answered, so its status and its refusal are not reported. A credential
 * being tried is then refused, since it could never work; any other role may be tried again, since the
 * app's next version may declare the host.
 */
export async function runConnectorCall(request: unknown, deps: ConnectorCallDeps): Promise<ConnectorCallResponse> {
  const read = readConnectorCall(request, deps.allowed);
  if ('refused' in read) return read.refused;
  const req = read.request;
  const def = deps.connectors.definition(req.provider);
  if (!def) return { ok: false, refused: true, error: `this version declares no connector ${req.provider}`, uses: [] };

  const uses: ConnectionUseOutcomeWire[] = [];
  const record = (u: ConnectionUseOutcomeWire): void => {
    uses.push(u.ok ? u : { ...u, error: u.error.slice(0, ERROR_MAX) });
    if (uses.length > CONNECTOR_CALL_MAX_USES) uses.shift();
  };
  // D-93 Q4: a named environment's connection answered from a recording sends nothing. The platform puts
  // the recording in the call, and admits the call no egress host either.
  const recorded = 'connection' in req ? req.connection.recorded : undefined;
  const network = recorded ? recordedConnectorFetch(recorded, req.provider) : deps.fetch;
  const bounded = deadlineFetch(network, deps.timeoutMs ?? 30_000);
  // D-81: a request carrying a secret field's value goes only where that field's `sentTo` admits.
  // A refusal throws a `ConnectorRefusal` before anything is sent, and is recorded below as a
  // failed use of the connection. A field this version declared no host for is not watched: a push
  // refuses one, and a version pushed before the binding keeps working as it did.
  const guarded = credentialBoundFetch(bounded, {
    provider: req.provider,
    secret: req.role === 'probe-candidate' ? req.secret : req.connection.secret,
    bindings: credentialBindingsOf(def.fields),
  });
  // The platform's refusal, while it may be why the call fails. Requests can overlap, so what ended last
  // does not decide it: a provider's failure alongside the refusal, or after it, explains the call instead,
  // and a success clears the refusal only if its request started after the refusal arrived.
  let blocked: string | null = null;
  let tick = 0;
  let blockedAt = 0;
  let providerFailedAt = 0;
  const probing = req.role === 'probe' || req.role === 'probe-candidate';
  // What a failed sweep can say it did not do: begin anything in its scope. A request still open may belong
  // to a branch of the sweep that lands once it is answered, so nothing is said while one is.
  let begunInScope = 0;
  let openRequests = 0;
  const nothingLanded = () => (req.role === 'sweep' && begunInScope === 0 && openRequests === 0 ? { nothingLanded: true as const } : {});
  const fetch: FetchLike = async (input, init) => {
    const started = Date.now();
    const begun = ++tick;
    openRequests += 1;
    try {
      const response = await guarded(input, init);
      const durationMs = Math.max(0, Date.now() - started);
      const refusal = await egressRefusalOf(req.provider, input, response);
      // No status: the provider gave none.
      const use = refusal !== null ? ({ ok: false, error: refusal, durationMs } as const) : settleConnectionUse(req.provider, durationMs, { response });
      if (refusal !== null) {
        blocked = providerFailedAt > begun ? null : refusal;
        blockedAt = ++tick;
      } else if (!use.ok) {
        blocked = null;
        providerFailedAt = ++tick;
      } else if (begun > blockedAt) blocked = null;
      record(use);
      return response;
    } catch (error) {
      providerFailedAt = ++tick;
      blocked = null;
      record(settleConnectionUse(req.provider, Math.max(0, Date.now() - started), { error }));
      throw error;
    } finally {
      openRequests -= 1;
    }
  };

  const store = new Map<string, unknown>('state' in req ? req.state.map((e) => [e.key, e.value]) : []);
  const writes = new Map<string, unknown>();

  try {
    const answered = await runRole(req, def, deps, fetch, store, writes, () => (begunInScope += 1));
    // A probe answers its failure rather than throwing it.
    const probe = blocked !== null && probing ? connectionProbe.safeParse(answered).data : undefined;
    const result = probe?.ok === false ? { ...probe, refused: req.role === 'probe-candidate', error: blocked } : answered;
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
    const failure = connectorCallFailureOf(e);
    // A platform code is another refusal (a landing's, say), which the last request did not cause.
    if (blocked !== null && failure.origin !== 'platform') {
      // A probe's failure is read by the person connecting; the rest keep the connector's own sentence for its author.
      const error = probing ? blocked : `${blocked} The connector said: ${errorText(e)}`.slice(0, ERROR_MAX);
      return { ok: false, refused: req.role === 'probe-candidate', error, uses, origin: 'unknown', ...nothingLanded() };
    }
    const waits = req.role === 'sweep' || req.role === 'sweep-connection' ? connectorPersonWaitOf(e) : undefined;
    return { ok: false, refused: isConnectorRefusal(e), error: errorText(e), uses, ...failure, ...nothingLanded(), ...(waits ? { waitsForPerson: waits } : {}) };
  }
}

async function runRole(
  req: ConnectorCallRequest,
  def: ConnectorDefinition,
  deps: ConnectorCallDeps,
  fetch: FetchLike,
  store: Map<string, unknown>,
  writes: Map<string, unknown>,
  /** Called before anything that may write in the scope is begun. */
  begins: () => void,
): Promise<unknown> {
  // Cut here too, whatever the call carried: a field this version has injected reaches no hook.
  if (req.role === 'probe-candidate') return probeAnswer(await def.probeCandidate(credentialForCode(def, req.secret), { fetch }));

  const { secret: carried, recorded: _, sessionKey, ...connection } = req.connection;
  // Never run without it: the code would have to keep its session in the clear, or not at all.
  if (def.sessionKey && !sessionKey) throw new ConnectorRefusal(`${req.provider}: this connector asks for a session key, and the call carried none`);
  const secret = credentialForCode(def, carried);
  const base: ConnectionContext = {
    connection,
    secret,
    ...(def.sessionKey ? { sessionKey } : {}),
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
  // #4315: one read link, signed with the credential. The hook is handed nothing it could call, and its
  // answer is parsed here; the platform judges the link itself before anyone sees it.
  if (req.role === 'presign') {
    if (!def.presign) throw new ConnectorRefusal(`${req.provider}: this connector signs no read links`);
    const signed = await def.presign.sign(
      { connection, secret, scope: { tenantId: connection.tenantId, scopeId: req.scopeId, operation: req.binding.operation, options: req.binding.options } },
      req.request,
    );
    return sourcePresignAnswer.parse(signed);
  }
  // #4315 §17: the platform makes every upload call itself; no connector code answers one.
  if (req.role === 'upload') throw new ConnectorRefusal(`${req.provider}: an upload is signed and made by the platform, never by a connector`);
  // #4315 §4.9: one file for the header check. It may list the folder, so it has `fetch`; it lands nothing.
  if (req.role === 'presign-sample') {
    if (!def.presign) throw new ConnectorRefusal(`${req.provider}: this connector signs no read links`);
    const itemId = await def.presign.sample({
      connection,
      secret,
      fetch,
      scope: { tenantId: connection.tenantId, scopeId: req.scopeId, operation: req.binding.operation, options: req.binding.options },
    });
    return sourcePresignSampleAnswer.parse({ itemId });
  }
  if (req.role === 'webhook') {
    if (!def.webhook) throw new ConnectorRefusal(`${req.provider}: this connector takes no webhook`);
    // Read only: deliveries run side by side under no lease, so the platform lands nothing an answer writing state carries.
    const readOnly = {
      ...base.state,
      put: async () => {
        throw new ConnectorRefusal(`${req.provider}: a webhook delivery writes no connector state; the sweep keeps the cursors`);
      },
    };
    const out = await def.webhook.handle(
      { ...base, state: readOnly, bindings: req.bindings.map((b) => ({ scopeId: b.scopeId, operation: b.operation, options: b.options })) },
      req.delivery,
    );
    return connectorConnectionSweepResult.parse({
      scopes: (out?.scopes ?? []).map((s) => {
        if (s.state && Object.keys(s.state).length > 0) throw new ConnectorRefusal(`${req.provider}: a webhook delivery writes no connector state; the sweep keeps the cursors`);
        return { scopeId: s.scopeId, land: s.land, state: [] };
      }),
      more: out?.more ?? false,
    });
  }
  // #4315 §4.11: one declared task on one item. It reads with `fetch`, as a sweep does, and lands
  // nothing: its answer names the item it read and what to land, for the platform to judge and land.
  if (req.role === 'process') {
    if (!def.process) throw new ConnectorRefusal(`${req.provider}: this connector processes no items`);
    if (!def.process.tasks.includes(req.request.task)) throw new ConnectorRefusal(`${req.provider}: this connector declares no '${req.request.task}' task`);
    const answer = await def.process.run(
      {
        connection,
        secret,
        fetch,
        scope: { tenantId: connection.tenantId, scopeId: req.scopeId, operation: req.binding.operation, options: req.binding.options },
      },
      req.request,
    );
    return sourceProcessAnswer.parse(answer);
  }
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
  const invoke = async <O>(operation: string, input?: unknown): Promise<O> => {
    begins();
    return (await deps.host.connectorInvokeLocal(id, tenantId, scopeId, operation, externalInput(input))) as O;
  };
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
      upload: async (input) => {
        begins();
        return attachmentRecord.parse(await deps.host.connectorAttachmentUploadLocal(id, tenantId, scopeId, input));
      },
      open: async (attachmentId): Promise<OpenedAttachment | null> => {
        const opened = await deps.host.connectorAttachmentOpenLocal(id, tenantId, scopeId, attachmentId, eventId);
        return opened && { ...opened, record: attachmentRecord.parse(opened.record) };
      },
    },
  };

  switch (req.role) {
    case 'bind':
      if (def.bind) {
        const options = await def.bind(ctx, req.options);
        const label = def.bindLabel?.(options)?.trim().slice(0, SOURCE_BINDING_LABEL_MAX);
        return connectorBindResult.parse({ options, ...(label ? { label } : {}) });
      }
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

/** One call handed to connector code that runs outside this script, with the host it may reach its scope through. */
export type ConnectorCallRun = (
  request: unknown,
  deps: { readonly host: ConnectorCallDeps['host']; readonly allowed: NonNullable<ConnectorCallDeps['allowed']> },
) => Promise<unknown>;

/** What {@link mountConnectorCalls} serves the two routes with. */
export interface ConnectorCallsMount<Env> {
  /** Absent, with no `run` either: both routes answer 501, as a deployment that mounted no connectors does. */
  connectors: VerticalConnectors | undefined;
  /** The code runs elsewhere: in an isolate of its own, for an entry whose script runs none of it (`facetConnectorCalls`). */
  run?: ConnectorCallRun | undefined;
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
    [CONNECTOR_CALL_PATH, ['bind', 'sweep', 'dispatch', 'presign', 'presign-sample', 'process', 'upload']],
  ] as const) {
    app.post(path, async (c) => {
      const { connectors, run } = deps;
      if (run) return externalJson(c, await run(await c.req.json(), { host: deps.hostFor(c.env), allowed: { roles, path } }));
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

export { EGRESS_HEADER } from '@substrat-run/contracts';

/** The outbound policy a call is dispatched under: the hosts the version declares, and whose they are. */
export interface OutboundHold {
  /** The version's declared `outbound` (package.json `substrat.outbound`). Empty: every host is refused. */
  hosts: readonly string[];
  /** The vertical's slug, named in the refusal as the egress worker names it. */
  slug: string | null;
  /** D-98 (#4846): the host this one call's customer typed in, admitted beside `hosts` over https on its own port. */
  connectionHost?: string;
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
    const { hostname: named, protocol, port } = new URL(input);
    const hostname = named.toLowerCase();
    if (matchesOutboundHost(hostname, hold.hosts)) return fetch(input, init);
    if (hostname === hold.connectionHost && protocol === 'https:' && port === '') return fetch(input, init);
    return undeclaredOutboundRefusal(hostname, hold.slug) as unknown as ConnectorResponse;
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
    connectorInvokeLocal: async (connectionId, tenantId, scopeId, operation, input) =>
      (await host.getConnectorScope(connectionId, scopeId, { tenantId })).invoke(operation, input),
    connectorAttachmentUploadLocal: async (connectionId, tenantId, scopeId, upload) =>
      (await host.getConnectorAttachments(connectionId, scopeId, undefined, { tenantId })).upload(upload),
    connectorAttachmentOpenLocal: async (connectionId, tenantId, scopeId, attachmentId, eventId) =>
      (await host.getConnectorAttachments(connectionId, scopeId, eventId === undefined ? undefined : { eventId }, { tenantId })).open(attachmentId),
  };
}

/** Where a call goes and the policy it runs under: the fields of the platform's call target a local run reads. */
export interface LocalConnectorTarget {
  slug: string;
  hosts: readonly string[];
  /** D-98 (#4846): the host this connection's customer typed in, as the platform's target carries it. */
  connectionHost?: string;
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
    const env: LocalEnv = { fetch: heldToOutbound(sent, { hosts: target.hosts, slug: target.slug, ...(target.connectionHost === undefined ? {} : { connectionHost: target.connectionHost }) }) };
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

/** What a request body may be as it crosses to the script: the forms `fetch` and RPC both take. */
async function crossing(input: string, init: NonNullable<Parameters<FetchLike>[1]>): Promise<ConnectorFacetSend['init']> {
  const { signal: _, headers, body, ...rest } = init as typeof init & { redirect?: string };
  const plain = Object.fromEntries(new Headers(headers as HeadersInit | undefined));
  if (body === undefined || body === null || typeof body === 'string' || body instanceof Uint8Array || isSizedByteStream(body)) {
    return { ...rest, headers: plain, ...(body === undefined || body === null ? {} : { body }) };
  }
  // A form, a blob or parameters: as the runtime would send it, its content type included.
  const made = new Request(input, { method: rest.method ?? 'POST', headers: plain, body: body as BodyInit });
  return { ...rest, headers: Object.fromEntries(made.headers), body: new Uint8Array(await made.arrayBuffer()) };
}

/** `fetch` for connector code whose isolate has no network: each request made by the script, for the call it is in. */
function fetchThrough(target: ConnectorFacetTarget): FetchLike {
  return async (input, init = {}) => {
    const signal = init.signal as AbortSignal | undefined;
    signal?.throwIfAborted();
    const sent = crossing(input, init).then((over) => target.send({ url: input, init: over }));
    if (!signal) return valueOf(await sent);
    // The signal does not cross: the script ends the request when the call does, and this side stops waiting now.
    let stop: () => void = () => {};
    const aborted = new Promise<never>((_resolve, reject) => {
      stop = () => reject(signal.reason);
      signal.addEventListener('abort', stop, { once: true });
    });
    try {
      return valueOf(await Promise.race([sent, aborted]));
    } finally {
      signal.removeEventListener('abort', stop);
      sent.catch(() => {});
    }
  };
}

/**
 * The app's connectors as their own isolate serves them (D-91): {@link runConnectorCall} over the target the
 * script made for the call (`facetConnectorCalls`), for the reach into the scope and for every request out.
 * The target takes no scope, connection or event: those are the script's, from the platform's request.
 */
export function connectorFacetCalls(connectors: VerticalConnectors): ConnectorFacetHandle {
  return {
    call: (target, request) =>
      runConnectorCall(request, {
        connectors,
        host: {
          connectorInvokeLocal: async (_connection, _tenant, _scope, operation, input) => valueOf(await target.invoke(operation, input)),
          connectorAttachmentUploadLocal: async (_connection, _tenant, _scope, upload) => valueOf(await target.upload(upload)),
          connectorAttachmentOpenLocal: async (_connection, _tenant, _scope, attachmentId) => valueOf(await target.open(attachmentId)),
        },
        fetch: fetchThrough(target),
      }),
  };
}
