import {
  deadlineFetch,
  globalFetch,
  type ConnectorHandler,
  type ConnectionBinder,
  type ConnectionOfTenant,
  type ConnectorSweeper,
  type FetchLike,
  type MailSender,
  type ScopeHost,
} from '@substrat-run/kernel';
import { connectionId, credentialBinding, isPlatformHost, isVerticalConnectorProvider, parsePlatformBaseDomains, platformActorId, scopeId, tenantId, type Connection, type ConnectionId, type CredentialBindings } from '@substrat-run/contracts';
import type { BillingCardDoors, ConnectFlowSpec, ConnectionInspector, PaymentCheckout, ScopeSync } from '@substrat-run/control-plane-api';
import {
  bindingChangeRefusal,
  bindingOptionsRefusal,
  ConnectionRelayError,
  connectionBindingOptions,
  connectionStateOf,
  keyedBindings,
  keyedDispatch,
  keyedInspection,
  keyedSweeper,
  openKeyedConnection,
  type CredentialGuard,
  type KeyedConnectorSpec,
} from '@substrat-run/control-plane-api';
import {
  SCRIVE_CALLBACK_ROUTE,
  SCRIVE_CONNECTION_GRANTS,
  SCRIVE_EVENTS,
  SCRIVE_QUIET_EVENTS,
  handleScriveCallback,
  runScriveCall,
  scriveCallConfig,
  scriveCallState,
  scriveConnectionActivity,
  scriveCredentialSummary,
  scriveCredentialHosts,
  scriveDeliveryOpens,
  scriveReturnCalls,
  sweepScriveReconciliations,
  type ScriveReconcileResult,
  type ScriveReturnDoor,
} from '@substrat-run/connector-scrive';
import {
  ConnectorCallFailed,
  connectionBindingDoor,
  environmentOwnableConnectionDoor,
  firstPartyConnectionDoor,
  firstPartyCheckout,
  firstPartyPassReturnDoor,
  firstPartyReturnDoor,
  mintedConnectionDoor,
  openFirstPartyConnection,
  sweepFirstPartyConnection,
  sweepFirstPartyScope,
  sweepFirstPartyScopes,
} from '@substrat-run/control-plane-api';
import {
  bindFortnoxScope,
  listFortnoxBindings,
  unbindFortnoxScope,
  FORTNOX_CONNECTION_GRANTS,
  FORTNOX_PROBE_TIMEOUT_MS,
  FORTNOX_PROBE_WRITES,
  FORTNOX_SWEEP_TIMEOUT_MS,
  fortnoxConnectionActivity,
  fortnoxCredentialSummary,
  fortnoxCredentialHosts,
  fortnoxCallConfig,
  fortnoxScopeBinding,
  fortnoxBoundScopes,
  fortnoxSweepPass,
  fortnoxSweepResultOf,
  runFortnoxCall,
  type FortnoxScopePoll,
  type FortnoxSweepResult,
} from '@substrat-run/connector-fortnox';
import {
  bindPlanimaScope,
  listPlanimaBindings,
  unbindPlanimaScope,
  PLANIMA_CONNECTION_GRANTS,
  PLANIMA_PASS_MS,
  planimaCallConfig,
  planimaConnectionActivity,
  planimaCredentialSummary,
  planimaCredentialHosts,
  planimaConnectionBindings,
  planimaSyncOfPages,
  runPlanimaCall,
  PLANIMA_SCRIPT_ROLES,
  type PlanimaConnectionSweepResult,
  type PlanimaSyncResult,
  type PlanimaSweepResult,
} from '@substrat-run/connector-planima';
import {
  WOOCOMMERCE_CONNECTION_GRANTS,
  WOOCOMMERCE_DISPATCHED_EVENTS,
  WOOCOMMERCE_PROVIDER,
  runWooCommerceCall,
  woocommerceBindingHealth,
  woocommerceConnectionActivity,
  woocommerceCredentialSummary,
  woocommerceCredentialHosts,
  woocommerceRequestedConnection,
  type WooCommerceBinding,
} from '@substrat-run/connector-woocommerce';
import {
  SHOPIFY_CONNECTION_GRANTS,
  SHOPIFY_PROVIDER,
  runShopifyCall,
  shopifyBindingHealth,
  shopifyConnectionActivity,
  shopifyCredentialSummary,
  shopifyCredentialHosts,
  type ShopifyBinding,
} from '@substrat-run/connector-shopify';
import {
  ICS_CONNECTION_GRANTS,
  ICS_PROVIDER,
  ICS_SCRIPT_ROLES,
  ICS_SCRIPT_SWEEP,
  icsBindingHealth,
  icsCredentialHosts,
  icsCredentialSummary,
  icsFeedUrl,
  runIcsCall,
  type IcsBinding,
} from '@substrat-run/connector-ics';
import {
  MAIL_VERIFIED_PREFIX,
  MICROSOFT365_CERTIFICATE_NAME,
  MICROSOFT365_CONNECTION_GRANTS,
  MICROSOFT365_FILES_EVENT,
  MICROSOFT365_PROVIDER,
  Microsoft365CertificateRefusal,
  SYNC_TIMEOUT_MS,
  bindMicrosoft365Scope,
  listMicrosoft365Bindings,
  unbindMicrosoft365Scope,
  microsoft365BoundScopes,
  microsoft365ScopeBinding,
  microsoft365CallConfig,
  microsoft365Certificate,
  microsoft365CredentialSummary,
  microsoft365CredentialHosts,
  microsoft365FilesRequestOf,
  microsoft365Mail,
  prepareMicrosoft365,
  runMicrosoft365Call,
  type Microsoft365SweepResult,
  type Microsoft365SyncResult,
} from '@substrat-run/connector-microsoft365';
import {
  BOLAGSVERKET_CONNECTION_GRANTS,
  BOLAGSVERKET_LOOKUP_REQUESTED,
  BOLAGSVERKET_PROVIDER,
  BOLAGSVERKET_SCRIPT_ROLES,
  bolagsverketCallConfig,
  bolagsverketCredentialSummary,
  bolagsverketCredentialHosts,
  bolagsverketEgressHosts,
  runBolagsverketCall,
  sweepBolagsverket,
  type BolagsverketConfig,
} from '@substrat-run/connector-bolagsverket';
import {
  STRIPE_CALLBACK_ROUTE,
  STRIPE_CALLBACK_TIMEOUT_MS,
  STRIPE_CHECKOUT_TIMEOUT_MS,
  STRIPE_CONNECTION_GRANTS,
  STRIPE_PROBE_TIMEOUT_MS,
  STRIPE_SWEEP_TIMEOUT_MS,
  StripeCheckoutRefusal,
  chargeStripeOverage,
  createStripeCardSetup,
  createStripeCheckout,
  handleStripeCallback,
  openStripeCardPortal,
  refreshStripeCard,
  runStripeCall,
  stripeConnectionActivity,
  stripeCredentialSummary,
  stripeCredentialHosts,
  stripeCheckoutCalls,
  stripeReturnCalls,
  stripeSweepPass,
  sweepStripe,
  type StripeConnectionDoor,
  type StripeConnectorOptions,
  stripeOverageRecords,
} from '@substrat-run/connector-stripe';
import {
  MAIL_IN_CONNECTION_GRANTS,
  MAIL_IN_CREDENTIAL_HOSTS,
  sweepMailIn,
} from '@substrat-run/connector-mail-in';
import { mailInInboundDeps, mailInProbes, type MailInEnv } from './mail-in.js';
import {
  carriesState,
  checksOutByCall,
  inProcessPrepare,
  landsByAnswer,
  opensDelivery,
  placedActivity,
  placedBind,
  placedDispatch,
  placedProbeServe,
  placedSweepServe,
  placedProbes,
  placedReconcile,
  placedSend,
  type ConnectorScriptEnv,
  type ConnectorScriptSpec,
} from './connector-scripts.js';
import { platformBindings } from './platform-bindings.js';
import { credentialGuard } from './credential-guard.js';
import { failureFacts } from './failure-facts.js';
import { LOOPBACK_MAIL_PROVIDER, loopbackMailSender, loopbackProbe, type LoopbackMailEnv } from './loopback-mail.js';

/**
 * The env slice the connectors read — declared HERE rather than in `worker.ts`, so a
 * second connector's configuration arrives with the connector instead of in a second
 * file. `Env` extends this, which is what makes one entry below the whole edit.
 */
export interface ConnectorEnv extends MailInEnv, ConnectorScriptEnv, LoopbackMailEnv {
  /**
   * Scrive API base for the platform-run connector pass (#574/#96) — the sweep, the
   * webhook ingress and the inspection reads (#605) all go through it.
   *
   * REQUIRED at use, with no default (#990). The connector used to fall back to the
   * TESTBED, which is right for a developer and wrong for a deployment: a production
   * credential sent to the testbed comes back 401, indistinguishable from a mistyped
   * key (#610). Both environments set it explicitly in `wrangler.jsonc` — production
   * `https://scrive.com` (the API lives under /api/v2 on the main host;
   * `api.scrive.com` does not resolve), TEST the testbed. Unset now throws at the
   * point of use, naming the var.
   */
  SCRIVE_BASE_URL?: string;
  /**
   * The control plane's own public origin — the base the webhook capability URL is
   * minted under. Absent ⇒ dispatch is poll-only, which is complete, just slower.
   */
  PLATFORM_CP_URL?: string;
  /**
   * Fortnox host overrides, for a test deployment pointed at a stub. Unset means the
   * REAL hosts (`api.fortnox.se`, `apps.fortnox.se`) — safe as a default where
   * Scrive's was not (#990), because Fortnox has no separate testbed origin to be
   * wrongly defaulted to: sandbox companies live on the production hosts.
   */
  FORTNOX_API_BASE?: string;
  FORTNOX_OAUTH_BASE?: string;
  /**
   * #2422: the scopes this deployment's Fortnox Connect asks for, when the dashboard's
   * `FORTNOX_SCOPES` overrides the connector's default. A consent lacking any of them shows as
   * "needs re-consent", so the two must name the same set. Unset means the connector's default.
   */
  FORTNOX_SCOPES?: string;
  /**
   * Planima host override, for a test deployment pointed at a stub. Unset means the
   * REAL host (`api.planima.se`) — safe as a default for Fortnox's reason: Planima runs
   * no separate testbed origin, so there is no wrong environment to default into.
   */
  PLANIMA_API_BASE?: string;
  /**
   * Microsoft host overrides (#2100), for a test deployment pointed at a stub. Unset means the
   * REAL hosts (`login.microsoftonline.com`, `graph.microsoft.com`) — safe for Fortnox's
   * reason: a test tenant lives on the production hosts, so there is no wrong environment.
   */
  MICROSOFT365_LOGIN_BASE?: string;
  MICROSOFT365_GRAPH_BASE?: string;
  /**
   * Bolagsverket environment (#2855): `test` for the acceptance environment, anything else
   * or unset for production. Bolagsverket issues a separate pair per environment, so a
   * deployment whose tenants paste test pairs sets this; the host overrides point either
   * one at a stub.
   */
  BOLAGSVERKET_ENV?: string;
  BOLAGSVERKET_TOKEN_URL?: string;
  BOLAGSVERKET_API_BASE?: string;
  /**
   * Stripe API override (#3189), for a test deployment pointed at a stub. Unset means the REAL
   * host (`api.stripe.com`) — safe as a default for Fortnox's reason: test mode is a property of
   * the tenant's key, not a separate origin, so there is no wrong environment to default into.
   */
  STRIPE_API_BASE?: string;
}

/**
 * K-68: the connection a provider's callback names, with its tenant. The URL a provider was registered
 * with carries the id alone, so the directory is asked once whose it is (`HostAdmin.connectionTenant`)
 * and every later read names that tenant. Only an id nobody holds is refused here: a directory that
 * cannot answer throws, so the route answers 500 and the provider retries.
 */
async function callbackConnection(host: ScopeHost, given: string | undefined): Promise<{ id: ConnectionId; of: ConnectionOfTenant } | { reason: string }> {
  const id = connectionId.safeParse(given ?? '');
  if (!id.success) return { reason: 'malformed connection id' };
  const tenant = await host.admin.connectionTenant({ connectionId: id.data });
  return tenant === null ? { reason: 'unknown connection' } : { id: id.data, of: { tenantId: tenant } };
}

/** One uniform answer for every callback rejection; the WHY stays server-side. */
export type ConnectorCallbackOutcome =
  | { accepted: false; reason: string }
  | { accepted: true; log: string };

/**
 * Everything the control plane needs to operate ONE connector — the four roles the same
 * package plays, gathered in one value (#990).
 *
 * Before this, wiring a connector was six hand edits scattered through `worker.ts`
 * (`connectionInspectorsFor`, the drain handler, the sweeper, `connectorGrants`, the
 * callback route, and the relay's connect-time gate reaching back into the first). Five
 * of the six are a silent no-op when forgotten — an unwired sweeper simply never polls —
 * so the failure mode of a second connector was a half-connected one. Now the six sites
 * iterate `CONNECTORS`, and a connector is present or absent as a whole.
 *
 * The dashboard's `PROVIDERS` catalog (`apps/dashboard/src/integrations.ts`) is the
 * deliberate exception: it is a different worker with a different job — the credential
 * FORM a human fills in — and `pnpm lint:connector-grants` is what holds the two
 * declarations to each other.
 */
/**
 * The inspector a REGISTERED connector hands over — `ConnectionInspector` with both
 * probes made **mandatory** (#1326).
 *
 * They are optional on the interface itself because that interface describes what a
 * caller may find, and a probe genuinely cannot be written for every provider that
 * might ever exist. They are required HERE because this array is the platform's own
 * fleet, and for a provider on it "we did not write one" is not an answer a tenant can
 * act on: `POST …/connections/:id/verify` answers `501 no probe registered for provider
 * 'x'`, which reads to the person clicking **Test connection** as the provider being
 * unreachable. Planima shipped with both probes exported and neither wired, and that
 * 501 is exactly what the first tenant to press the button got.
 *
 * So the rule is: a connector carries a probe, and this type is what refuses one that
 * does not. If a provider truly offers no cheap authenticated read to probe with, say
 * so in the registration by writing a probe that returns `{ ok: false, refused: false,
 * error: '<provider> exposes no verification read' }` — a stated absence a console can
 * render, rather than a route that 501s.
 *
 * `activity` and `credential` stay optional on purpose: an absent one degrades a console
 * view, where an absent probe breaks a flow the tenant is standing in.
 */
export type RegisteredConnectionInspector = ConnectionInspector &
  Required<Pick<ConnectionInspector, 'probe' | 'probeCandidate'>>;

export interface ConnectorRegistration {
  /** The provider slug — what connection rows, dispatch kinds and grants are keyed by. */
  readonly provider: string;
  /**
   * The standing grants a connection of this provider is healed toward (#726 gap 2).
   * Read from the connector's own exported constant, never re-listed here: a second
   * copy is how the dashboard catalog came to disagree with the connector (#716).
   */
  readonly grants: readonly string[];
  /**
   * #605 — what this connector can ANSWER about a connection. Both probes are required;
   * {@link RegisteredConnectionInspector} says why.
   */
  inspector(env: ConnectorEnv): RegisteredConnectionInspector;
  /**
   * D-81: where a value of each secret field of this provider's credential may be sent, for this
   * deployment's hosts and this connection's own fields (a WooCommerce store, a Shopify shop). Read
   * from the connector's own export and parsed by `credentialBinding`, never re-listed here. Every
   * secret field the dashboard door renders has an entry (`pnpm lint:connector-grants`); a key the
   * connector stores beside the form (Microsoft 365's generated private keys) has one too. A base
   * this deployment does not configure binds its fields nowhere, since nothing can be sent to it.
   */
  credentialHosts(env: ConnectorEnv, secret: Readonly<Record<string, string>>): CredentialBindings;
  /**
   * #574 phase 3 — the outbound half. The SAME closure a self-host registers
   * in-process; only the host running it changes.
   *
   * OPTIONAL, because a poll-only connector is a complete connector: Fortnox has no
   * dispatch by design (nothing inside a scope initiates a bookkeeping read — the
   * books change at the provider, and the sweep finds out by looking). Absent means
   * no `connector:<provider>` intent kind is drainable, which is right: an intent of
   * that kind could only ever have been enqueued by mistake.
   */
  /*
   * `host` is the control plane's own, for a connector that lands its answer from the dispatch
   * itself (Bolagsverket opens the scope as the connection with `host.getConnectorScope`). A
   * dispatch's `ConnectorContext` holds no scope, and a sweep or a callback is handed the same
   * host already.
   */
  dispatch?(env: ConnectorEnv, host: ScopeHost): ConnectorHandler;
  /**
   * #3530 step 6: the dispatch a named environment given connections of its own runs, held to a
   * connection its scope OWNS and refusing the tenant's (production's). Absent, this provider's routed
   * event stays inert in every environment but production, because `dispatch` opens the tenant's.
   * Only a provider whose connection a scope may own (`scopeOwned` or `environmentOwned`) can set it.
   * WooCommerce, Scrive, Microsoft 365 and Bolagsverket do.
   */
  ownDispatch?(env: ConnectorEnv, host: ScopeHost): ConnectorHandler;
  /** The poll floor (#574): re-read the provider's truth and write it back. */
  sweep(env: ConnectorEnv): ConnectorSweeper;
  /**
   * #2672: poll ONE scope's bindings now, for the sync relay, inside the budget and deadline a pass
   * has. Absent, the relay answers 501 for the provider: its sweep can only poll a whole connection.
   * A provider with `sweepEveryMinutes` must not add one before the cadence ignores a scope's own
   * poll, or a manual poll of one scope postpones the connection's other bindings.
   */
  syncScope?(env: ConnectorEnv): ScopeSync;
  /** Poll this provider's connections no more often than this many minutes; absent means every pass. */
  readonly sweepEveryMinutes?: number;
  /**
   * The longest one healthy sweep of this provider is built to read for, where that is more than a
   * connection's default active time a day allows for at its cadence
   * ({@link connectorSweepDailyActiveMsFor}). Declared with `sweepEveryMinutes`.
   */
  readonly sweepPassMs?: number;
  /**
   * This provider's failing scheduled sweeps are run again at their usual cadence however often
   * they fail: no wait is recorded for them, and none is held. Absent, a sweep that provably
   * achieved nothing is waited out in growing steps.
   */
  readonly sweepNeverWaitedOut?: true;
  /**
   * #2316: this provider's bindings record the connection's `externalAccountRef`, because one
   * (tenant, vertical) holds a connection per external account and the sweep opens the credential
   * by it. A binding that does not carry the connection's account is re-written by the connector
   * pass. Absent for a provider with one connection per (tenant, vertical). Fortnox (account from a
   * credential field) and Stripe (account from the probe, #3211) set it.
   */
  readonly accountOnBinding?: true;
  /**
   * #2611: the platform mints this provider's connections itself — a mail-in address is requested
   * for a scope, never pasted — so no dashboard door connects it, and `pnpm lint:connector-grants`
   * does not ask for one. Its `probeCandidate` refuses every credential, so the paste relay cannot
   * create one either.
   */
  readonly minted?: true;
  /**
   * #3530 step 6: a fixture for gathering evidence on a test deployment, never a provider a tenant
   * connects (loopback mail). No dashboard door offers it, and `pnpm lint:connector-grants` refuses
   * one that does; its probes refuse every credential on a deployment that does not offer it, so
   * production can store none.
   */
  readonly testOnly?: true;
  /**
   * #2732: this provider's connector opens a scope's OWN connection (`openConnection`'s owner
   * selector) wherever it opens one, so a scope may hold its own through the relay's
   * `owner: 'scope'` and bind it, and the tenant's inspection routes open it through the inspector
   * (#3201). Absent, its connections are the tenant's, and the relay refuses a scope's own: its sweep,
   * dispatch and inspection open the tenant's connection by key. WooCommerce and Shopify set it (#3201),
   * and Fortnox (#3410).
   */
  readonly scopeOwned?: true;
  /**
   * #3530 step 6: the scope of a named environment given connections of its own may hold its own
   * connection of this provider, which no install's scope may (it is not `scopeOwned`), so the relay
   * asks no on-request landing of it when it is stored. Its `ownDispatch` sends through that
   * connection, its sweep and callback open it for the scope their records name, and a value the scope
   * seals is sealed to it. Scrive sets it, landing through the connection's standing grants with no
   * binding; Microsoft 365 and Bolagsverket set it, and the scope binds its folder (Microsoft 365) or
   * its landing (Bolagsverket) through the binding relay under an on-request landing its running
   * version declares, as any scope binds its own connection.
   */
  readonly environmentOwned?: true;
  /**
   * The webhook ingress, for a provider that calls back (#96). Absent is a complete
   * connector — push collapses the sweep's latency, it never replaces it.
   *
   * `route` is a Hono `:param` pattern; whatever it captures is handed to `handle` as
   * the ref. Unauthenticated by design where the provider signs nothing: the token
   * minted into the URL is the whole authentication, and the handler is what checks it.
   * `request` is the call's raw body and headers, for a provider that signs them (Stripe,
   * #3189): a signature is over the exact bytes, so the route reads the body as text and
   * parses nothing before the handler has checked it.
   */
  readonly callback?: {
    readonly route: string;
    handle(
      env: ConnectorEnv,
      host: ScopeHost,
      ref: Record<string, string | undefined>,
      request: { body: string; headers: { get(name: string): string | null } },
    ): Promise<ConnectorCallbackOutcome>;
  };
  /**
   * The BROWSER CONSENT ROUND that creates this provider's connection, when the platform
   * hosts one (connections.md §3.5.3). Absent means the credential is pasted instead —
   * a complete connector, just a different door (`/internal/connections/upsert`).
   *
   * Only the entry path is declared here, and deliberately so: the round itself lives on
   * the platform origin that owns the provider's registered `redirect_uri`, which is not
   * this worker. What this array decides is whether `/internal/connections/connect-url`
   * will mint a state for the provider at all — so a vertical asking to connect something
   * with no consent round gets a 404 naming the paste door, rather than a URL that
   * dead-ends.
   */
  readonly consent?: {
    /** Absolute path on the connect origin, taking the signed state as `?token=`. */
    readonly startPath: string;
  };
  /**
   * #2098 — this connection can send mail as addresses the tenant owns. The email relay
   * routes a vertical's message to it when the message's `from` is one of its `senders`.
   * Absent is a complete connector that sends no mail.
   *
   * The dashboard door says the same thing with `sendsMail` (`pnpm lint:connector-grants`
   * holds the two equal), so a tenant can tell from the door that this connection will send
   * as them.
   */
  mail?(env: ConnectorEnv): MailSender;
  /**
   * #3189 — this connection takes payments: the checkout relay opens a hosted checkout through it,
   * inside the request, for the scope it is bound to. Absent is a complete connector that takes no
   * money; the relay answers 501 for it. A refusal the vertical should read is a
   * `ConnectionRelayError`; anything else is the provider not answering, said as a 503.
   */
  checkout?(env: ConnectorEnv): PaymentCheckout;
}

/**
 * A var a connector cannot work without, read at the point of use.
 *
 * Deliberately a throw rather than a default: the whole class of bug this closes is a
 * default that is right for a developer and wrong for a deployment (#610, #990). A
 * throw here fails THAT connector's operation loudly — the drain settles the intent
 * pending, the sweep lands the error in `report.errors`, the inspection route 500s —
 * while every other part of the control plane keeps working.
 */
function required(value: string | undefined, name: string): string {
  if (!value) throw new Error(`${name} is not set — the connector has no provider base to call`);
  return value;
}

/** A connector's structural credential declaration (D-81), parsed: a host outside the outbound grammar throws here. */
function credentialBindingsOf(raw: Readonly<Record<string, { hosts: string[]; methods?: string[]; paths?: string[] }>>): CredentialBindings {
  return Object.fromEntries(Object.entries(raw).map(([key, binding]) => [key, credentialBinding.parse(binding)]));
}

/**
 * D-81 (#3640): the guard every `fetch` handed to `provider`'s code beside a connection's credential
 * goes through, read from the registration's own `credentialHosts` for this deployment and that
 * credential. Enforcing for every provider, with no setting (`credential-guard.ts`).
 */
function guardFor(env: ConnectorEnv, provider: string): CredentialGuard {
  return credentialGuard(provider, bindingsFor(env, provider));
}

/** `provider`'s binding for an opened credential: its registration's `credentialHosts` for this deployment. */
function bindingsFor(env: ConnectorEnv, provider: string): (secret: Readonly<Record<string, string>>) => CredentialBindings {
  return (secret) => {
    const registration = CONNECTORS.find((c) => c.provider === provider);
    if (!registration) throw new Error(`no connector is registered for ${provider}`);
    return registration.credentialHosts(env, secret);
  };
}

/** The same fields, each bound nowhere: for a deployment that configures no base to send them to. */
function sentNowhere(raw: Readonly<Record<string, unknown>>): Record<string, { hosts: string[] }> {
  return Object.fromEntries(Object.keys(raw).map((key) => [key, { hosts: [] }]));
}

/**
 * Scrive's options for one dispatch, built per delivery rather than at wiring time: the drain's whole
 * handler map is constructed up front, so a `required` that fired there would stop EVERY intent
 * draining over one connector's missing var. Inside the call it fails only this dispatch, which then
 * settles pending and retries — recoverable by setting the var.
 */
/**
 * The configuration every Scrive call carries: the provider base, and the origin its callbacks
 * terminate on (THIS worker's phase-2 ingress, `scriveCallbackPath` under it), only when the deployment
 * knows its own public origin; without it a dispatch is poll-only. A missing provider base refuses the
 * call that needs it, not every other.
 */
const scriveConfig = (env: ConnectorEnv): Record<string, string> =>
  scriveCallConfig({ baseUrl: required(env.SCRIVE_BASE_URL, 'SCRIVE_BASE_URL'), ...(env.PLATFORM_CP_URL ? { callbackBase: env.PLATFORM_CP_URL } : {}) });

/**
 * Scrive over the one call contract (D-73, #3377): its probes and its dispatch are calls the control
 * plane makes into `runScriveCall`, in this process, and its code is handed one connection per call
 * and never the platform. A dispatch is handed the delivery's doors (a party's sealed address, the
 * bound document's bytes), or, with `scrive` in `CONNECTOR_DELIVERY_IN_CALL` (unset everywhere) and in
 * `CONNECTOR_STATE_IN_CALL`, carries what the platform opened for it as `scriveDeliveryOpens` names it,
 * the bytes beside the call. It runs
 * here whatever `REMOTE_CONNECTORS` says. Its ledger is handed live, or, with `scrive` in
 * `CONNECTOR_STATE_IN_CALL` (unset everywhere), carried in the call as `scriveCallState` names it, with
 * the writes answered and applied here: the state a hop would carry. Scrive has no script.
 */
function scriveSpec(env: ConnectorEnv): ConnectorScriptSpec {
  return {
    provider: 'scrive',
    events: SCRIVE_EVENTS,
    serve: async (request, io) => {
      // Nothing beside the call that it carries: a dispatch reads its provider base and callback origin from `config`.
      const answer = await runScriveCall(request, io);
      if (answer.status !== 200) throw new Error(answer.body.error);
      return answer.body;
    },
    config: () => scriveConfig(env),
    hosts: () => [new URL(required(env.SCRIVE_BASE_URL, 'SCRIVE_BASE_URL')).hostname],
    guard: guardFor(env, 'scrive'),
    carriedState: scriveCallState,
    deliveryOpens: scriveDeliveryOpens,
  };
}

/**
 * Scrive's delivery, production's or (`own`, #3530 step 6) a named environment's through a connection
 * its scope owns. A missing provider base refuses it before anything is opened, as it always did.
 */
function scriveDispatch(env: ConnectorEnv, opts?: { own: true }): ConnectorHandler {
  const placed = placedDispatch(scriveSpec(env), {
    // Opened: the platform opens the sealed contacts and the bound document and the call carries them, when
    // the call carries its ledger too; otherwise the delivery's doors are handed beside the call.
    ...(opensDelivery(env, 'scrive') ? { opened: true as const } : { delivery: true as const }),
    quietWithout: SCRIVE_QUIET_EVENTS,
    // #3377: the provider base and the callback origin ride in the call, as a probe's do.
    config: true,
    ...(opts?.own ? { own: true as const } : {}),
    ...(carriesState(env, 'scrive') ? { carried: true as const } : {}),
  });
  return async (ctx, event) => {
    required(env.SCRIVE_BASE_URL, 'SCRIVE_BASE_URL');
    await placed(ctx, event);
  };
}

/** The reader of a scope's reach for Scrive's return path: a door's own read, never recorded as an access. */
const SCRIVE_RETURN_ACTOR = platformActorId.parse('01JZ00000000000000000000SE');

/**
 * Scrive's return path (the sweep and the callback, #3377): one call of the contract's `reconcile` role per
 * dispatch ledger row, in this process. The connection is opened where the row says: the tenant's, as
 * before, or (#3530 step 6) the connection of the scope the row names, while that scope may still make
 * effects; a connection that cannot be opened there is refused before Scrive is asked. The call carries
 * the credential, the row, its scope and the provider base, and is handed the ledger live and doors into
 * that one scope beside it; with `scrive` in `CONNECTOR_STATE_IN_CALL`, the call carries its row instead
 * and the writes it answers are applied here. The connector is handed no opener and no host.
 */
function scriveDoor(env: ConnectorEnv, host: ScopeHost, id: string, { fetch, of }: SweepIo): ScriveReturnDoor {
  return firstPartyReturnDoor<ScriveReconcileResult>(
    environmentOwnableConnectionDoor(host, id, 'scrive', { fetch, of, guard: guardFor(env, 'scrive'), actor: SCRIVE_RETURN_ACTOR }),
    'scrive',
    // §5.1: a reconcile placed on Scrive's script, where its registration declares one serving `reconcile`
    // (none does yet) and `REMOTE_CONNECTORS` names it, lands through a door the router signs: the one
    // operation Scrive's reconcile invokes, and the one sealed PDF it uploads.
    placedReconcile(
      scriveReturnCalls({ baseUrl: () => required(env.SCRIVE_BASE_URL, 'SCRIVE_BASE_URL'), ...(carriesState(env, 'scrive') ? { carried: true as const } : {}) }),
      scriveSpec(env),
      {
        env,
        state: (connection, tenant) => connectionStateOf(host.admin, connectionId.parse(connection), { tenantId: tenantId.parse(tenant) }),
        landings: { operations: ['protocol/record-signature'], uploads: 1 },
      },
    ),
  );
}

/**
 * Every Scrive call that reaches the provider is a call of the one contract, in this process (#3377): the
 * probes, the dispatch, a console read that asks Scrive (`activity`) and the return path (`reconcile`).
 */
const SCRIVE: ConnectorRegistration = {
  provider: 'scrive',
  grants: SCRIVE_CONNECTION_GRANTS,
  // No base configured: nothing can be sent, so the connector's own fields are bound nowhere.
  credentialHosts: (env) => credentialBindingsOf(env.SCRIVE_BASE_URL ? scriveCredentialHosts(env.SCRIVE_BASE_URL) : sentNowhere(scriveCredentialHosts())),
  inspector: (env) => ({
    ...placedProbes(env, scriveSpec(env)),
    // #3377: a read that asks Scrive is the contract's `activity` call; the ledger alone is projected
    // here with nothing opened, so it still answers when the credential cannot be opened, and a live
    // join whose connection cannot be opened degrades to it, as a provider failure does.
    activity: async (h, row, opts) => {
      const baseUrl = required(env.SCRIVE_BASE_URL, 'SCRIVE_BASE_URL');
      const ledger = () => scriveConnectionActivity({ state: firstPartyConnectionDoor(h, row.id, 'scrive', { fetch: globalFetch, of: ofRow(row) }).state }, { baseUrl });
      if (opts.source !== 'provider' && !opts.live) return ledger();
      return placedActivity(scriveSpec(env), { timeoutMs: 15_000, ...(carriesState(env, 'scrive') ? { carried: true as const } : {}) })(
        h,
        row,
        opts,
        opts.source === 'provider' ? undefined : ledger,
      );
    },
    credential: async (h, row) =>
      scriveCredentialSummary((await openFirstPartyConnection(h, { tenantId: row.tenantId, vertical: row.vertical, provider: 'scrive', connectionId: row.id }, { fetch: globalFetch, guard: guardFor(env, 'scrive') })).secret),
  }),
  environmentOwned: true,
  dispatch: (env) => scriveDispatch(env),
  // #3530 step 6: the same delivery for a named environment's scope, through its own Scrive account alone.
  ownDispatch: (env) => scriveDispatch(env, { own: true }),
  sweep: (env) => async (h, id, o) => {
    required(env.SCRIVE_BASE_URL, 'SCRIVE_BASE_URL');
    const result = await sweepScriveReconciliations(scriveDoor(env, h, id, o), o.inactiveScopes);
    // #1927: a signature Scrive holds and the instance does not needs a person. The
    // ledger row carries it for the activity view; this puts it in the worker's logs
    // too. Ids only — the reasons name the parties.
    if (result.needsAttention.length > 0) {
      console.warn('scrive-sweep: needs attention', {
        connectionId: id,
        requests: result.needsAttention.map(({ instanceId, requestId, signedAt }) => ({
          instanceId,
          requestId,
          signedAt,
        })),
      });
    }
    return result;
  },
  callback: {
    route: SCRIVE_CALLBACK_ROUTE,
    handle: async (env, host, ref) => {
      required(env.SCRIVE_BASE_URL, 'SCRIVE_BASE_URL');
      const named = await callbackConnection(host, ref.connectionId);
      if ('reason' in named) return { accepted: false, reason: named.reason };
      const door = scriveDoor(env, host, named.id, { fetch: globalFetch, of: named.of });
      const outcome = await handleScriveCallback(door, { instanceId: ref.instanceId ?? '', token: ref.token ?? '' });
      if (!outcome.accepted) return { accepted: false, reason: outcome.reason };
      const { recorded, complete, documentStatus } = outcome.result;
      return {
        accepted: true,
        log: `${ref.instanceId}: recorded ${recorded.length}, status ${documentStatus}${complete ? ', complete' : ''}`,
      };
    },
  },
};

/**
 * Fortnox (#1203, #1220) — inbound accounting, poll-only. No dispatch (nothing in a
 * scope initiates the work) and no callback (Fortnox pushes nothing); the consent
 * round that CREATES a connection runs on the platform's connect origin
 * (`/api/integrations/fortnox/…`) and relays the sealed triple here like any other
 * credential. What this registration adds is everything after that: the connect-time
 * probe (#605) that refuses a broken triple before it lands, the sweep that polls each
 * bound scope's books, and the inspection views a console reads.
 *
 * `consent` is what lets a VERTICAL start that round for its own user (§3.5.3) — a
 * bureau's staff connect a client company from the bookkeeping screen they already work
 * in, with no dashboard account. Fortnox is the provider that forces the case: consent
 * is per company and there is no bulk grant, so a bureau runs the round as often as it
 * takes on new clients.
 */
/** #2422: the set a consent is held to, when this deployment asks for other scopes than the default. */
const fortnoxConsentScopes = (env: ConnectorEnv): { consentScopes?: string[] } => {
  const scopes = (env.FORTNOX_SCOPES ?? '').split(/[\s,]+/).filter(Boolean);
  return scopes.length > 0 ? { consentScopes: scopes } : {};
};

/** The host overrides and the consent set this deployment's Fortnox calls carry. */
const fortnoxOptions = (env: ConnectorEnv) => ({
  ...(env.FORTNOX_API_BASE ? { apiBase: env.FORTNOX_API_BASE } : {}),
  ...(env.FORTNOX_OAUTH_BASE ? { oauthBase: env.FORTNOX_OAUTH_BASE } : {}),
  ...fortnoxConsentScopes(env),
});

/**
 * Fortnox over the one call contract (D-73, #3377): its probes are `runFortnoxCall` calls in this
 * process, opened by the company the row is keyed on and the scope that owns it (`keyedInspection`).
 * A stored connection's probe answers what the consent covers as a write of the connection's state,
 * which the platform makes (`probeWrites`). A poll of one scope on request is a `sweep` call carrying
 * the deployment's configuration ({@link pollFortnox}), and so is each bound scope of the scheduled sweep
 * ({@link sweepFortnox}). The bindings are no role of the contract, and are handed one connection's
 * binding door; none is handed a `HostAdmin`.
 */
const fortnoxSpec = (env: ConnectorEnv): KeyedConnectorSpec => ({
  provider: 'fortnox',
  guard: guardFor(env, 'fortnox'),
  probeWrites: FORTNOX_PROBE_WRITES,
  // A failed call answers its status and who refused (#3377), which `keyedInspection` rebuilds as the error.
  serve: (request, io) => runFortnoxCall(request, { fetch: io.fetch, options: fortnoxOptions(env) }),
});

/** What the platform's pass hands a sweeper: its egress, and the connection's tenant off the row it read. */
type SweepIo = Parameters<ConnectorSweeper>[2];

/** A connection row's tenant, as a directory call on that connection names it (K-68). */
const ofRow = (row: Pick<Connection, 'tenantId'>): ConnectionOfTenant => ({ tenantId: row.tenantId });

/**
 * Fortnox's scheduled sweep over the one call contract (D-73, #3377): every bound scope swept with one
 * call of the `sweep` role, opened where that scope's binding says the connection lives (the company it
 * is keyed on, and the scope that owns it) and carrying this deployment's configuration (the provider
 * hosts and the consent set) in the call, with nothing of it handed beside. Beside each call, in this
 * process, go the connection's live state and doors into its scopes and their attachments, which no hop
 * carries, and the pass: every binding on a connection reads the same company, so the calls of one pass
 * spend one budget of invoice details and one rate window between them, as one pass always did. One
 * scope failing never stops another, and the pass answers what it always answered.
 */
async function sweepFortnox(env: ConnectorEnv, h: ScopeHost, id: string, { fetch, of, inactiveScopes }: SweepIo): Promise<FortnoxSweepResult> {
  const door = firstPartyConnectionDoor(h, id, 'fortnox', { fetch, of, timeoutMs: FORTNOX_SWEEP_TIMEOUT_MS, guard: guardFor(env, 'fortnox') });
  const pass = fortnoxSweepPass();
  const swept = await sweepFirstPartyScopes<{ swept: FortnoxSweepResult }>(
    // The plain door opens the tenant's or the owner the binding names, whatever scope the call is for.
    { state: door.state, open: (at) => door.open(at) },
    'fortnox',
    {
      scopes: fortnoxBoundScopes,
      inactiveScopes,
      binding: (state, scopeId) => fortnoxScopeBinding(id, state, scopeId),
      config: fortnoxCallConfig(fortnoxOptions(env)),
      serve: (request, io) => runFortnoxCall(request, { ...io, pass }),
    },
  );
  return fortnoxSweepResultOf(swept.results.map((r) => r.swept), swept.failed);
}

/**
 * A poll of one scope on request (#2672), over the contract (D-73, #3377): one `sweep` call, opened
 * where the scope's binding says the connection lives, carrying the binding and this deployment's
 * configuration (the provider hosts and the consent set), and handed the connection's live state and
 * doors into its scopes beside it, in this process. Nothing is passed beside the call that the call
 * could carry. A binding whose connection cannot be opened there answers `failed`, as the poll did.
 */
async function pollFortnox(env: ConnectorEnv, h: ScopeHost, row: Pick<Connection, 'id' | 'tenantId'>, scopeId: string): Promise<FortnoxScopePoll> {
  const swept = await sweepFirstPartyScope(
    h,
    row.id,
    'fortnox',
    scopeId,
    { fetch: globalFetch, of: ofRow(row), timeoutMs: FORTNOX_SWEEP_TIMEOUT_MS, guard: guardFor(env, 'fortnox') },
    {
      binding: (state) => fortnoxScopeBinding(row.id, state, scopeId),
      config: fortnoxCallConfig(fortnoxOptions(env)),
      serve: (request, io) => runFortnoxCall(request, io),
    },
  );
  if (swept.outcome === 'not-bound') return { outcome: 'not-bound', pending: false, errors: [] };
  if (swept.outcome === 'unopened') return { outcome: 'failed', pending: false, errors: [swept.error] };
  // A failure is answered, never thrown (#3377); the relay reads it by its message, as it read the throw.
  if (!swept.response.ok) throw new ConnectorCallFailed(swept.response);
  return (swept.response.result as { poll: FortnoxScopePoll }).poll;
}

const FORTNOX: ConnectorRegistration = {
  provider: 'fortnox',
  grants: FORTNOX_CONNECTION_GRANTS,
  credentialHosts: (env) => credentialBindingsOf(fortnoxCredentialHosts(fortnoxOptions(env))),
  accountOnBinding: true,
  sweepNeverWaitedOut: true,
  // #3410: a scope may hold its own company's connection, started from the vertical by a consent
  // round asked for as the scope's own, so each of a tenant's stores lands only its own books.
  // Every open names the owner: the binding records it, the inspector reads it off the row.
  scopeOwned: true,
  inspector: (env) => {
    // Each provider call of a probe is bounded, as a person is waiting on the form.
    const inspection = keyedInspection(fortnoxSpec(env), { fetch: deadlineFetch(globalFetch, FORTNOX_PROBE_TIMEOUT_MS) });
    return {
      // #2316: the company rides on the binding, so the sweep opens THIS company's credential when a
      // bureau has several connected.
      bindScope: (h, row, target) =>
        bindFortnoxScope(connectionBindingDoor(h, row.id, ofRow(row)), {
          ...target,
          connectionId: row.id,
          externalAccountRef: row.externalAccountRef,
          ownerScopeId: row.ownerScopeId,
        }),
      bindings: (h, row) => listFortnoxBindings(connectionBindingDoor(h, row.id, ofRow(row)).state),
      unbindScope: (h, row, scopeId) => unbindFortnoxScope(connectionBindingDoor(h, row.id, ofRow(row)).state, scopeId),
      probe: inspection.probe,
      activity: async (h, row) => fortnoxConnectionActivity(connectionBindingDoor(h, row.id, ofRow(row)).state),
      credential: async (h, row) => fortnoxCredentialSummary(await inspection.secret(h, row)),
      probeCandidate: inspection.probeCandidate,
    };
  },
  sweep: (env) => async (h, id, o) => sweepFortnox(env, h, id, o),
  syncScope: (env) => (h, row, scopeId) => pollFortnox(env, h, row, scopeId),
  consent: { startPath: '/api/integrations/fortnox/connect' },
};

/**
 * Planima (#1308) — planned facility maintenance, poll-only and read-only. No dispatch
 * (this connector never writes to Planima), no callback (Planima pushes nothing) and no
 * consent round: the credential is one static API token a person mints in Planima and
 * pastes into the dashboard's door, so `/internal/connections/upsert` is the whole
 * connect path.
 *
 * Which makes the connect-time probe the only thing standing between a typo and a
 * connection that looks healthy and syncs nothing — and makes the account question a
 * real one: a token from the wrong Planima login is perfectly valid and reads somebody
 * else's buildings. `probePlanimaSecret` reads `/organizations` and names them back, so
 * the person pasting sees whose plan they just connected.
 */
/** One Planima call of the contract, served in this process: a call the connector refuses to serve is the platform's failure. */
async function servePlanima(request: unknown, io: { fetch: FetchLike }) {
  // No `rethrow`: a failed call answers its status and who refused (#3377), which the probes rebuild as the error.
  const answer = await runPlanimaCall(request, { fetch: io.fetch });
  if (answer.status !== 200) throw new Error(answer.body.error);
  return answer.body;
}

/** The deployment's configuration a Planima call carries: the provider host, when it is overridden. */
const planimaConfig = (env: ConnectorEnv) => planimaCallConfig(env.PLANIMA_API_BASE ? { apiBase: env.PLANIMA_API_BASE } : {});

/**
 * Planima over the one call contract (D-73, #3377): its probes and its sweep are `runPlanimaCall`
 * calls. It has no dispatch. Its registration declares a script for the sweep (`PLANIMA_SCRIPT_ROLES`,
 * phase 2), but a sweep carries the connection's credential and every binding is enforced (D-81), and no
 * script declares that it enforces a binding carried in a sweep, so every call is served in this process.
 */
function planimaSpec(env: ConnectorEnv): ConnectorScriptSpec {
  return {
    provider: 'planima',
    script: { roles: PLANIMA_SCRIPT_ROLES },
    serve: servePlanima,
    config: () => planimaConfig(env),
    hosts: () => [new URL(env.PLANIMA_API_BASE ?? 'https://api.planima.se').hostname],
    guard: guardFor(env, 'planima'),
  };
}

/**
 * The sweep, as calls of the contract's `sweep-connection` role (#3376, #3377): one call for the
 * whole connection (up to 100 bindings), carrying every binding, the rows that hold their cursors
 * and the provider host in its `config`, which answers what each scope lands; the platform lands it
 * through each binding's operation as the connection, and writes each scope's cursor only after all
 * of its pages landed. In process, one call answers any number of pages and Planima's own `report`.
 * A plan too large for one pass is read and landed over several: the call stops short of the pass's
 * limit and answers how far it came, as that scope's state, and the next pass's call carries it.
 *
 * An answer in the wire's shape, which has no `report` (what Planima's script answers), is read too: a
 * scope that landed is read back off its pages (`planimaSyncOfPages`), a call that landed nothing and has
 * no `more` found its plan unchanged. No call is placed on the script today (see {@link planimaSpec}).
 */
async function sweepPlanima(env: ConnectorEnv, host: ScopeHost, id: Parameters<ConnectorSweeper>[1], { fetch, of, inactiveScopes }: SweepIo): Promise<PlanimaSweepResult> {
  const spec = planimaSpec(env);
  type Answered = PlanimaConnectionSweepResult | { scopes: { scopeId: string; land: unknown[] }[]; more: boolean; report?: undefined };
  const swept = await sweepFirstPartyConnection<Answered>(host, id, 'planima', { fetch, of, guard: guardFor(env, 'planima') }, {
    bindings: planimaConnectionBindings,
    inactiveScopes,
    config: planimaConfig(env),
    serve: (request, io) => spec.serve(request, { fetch: io.fetch }),
  });
  const landed = new Set(swept.landed);
  const synced: PlanimaSyncResult[] = [];
  const failed: { scopeId: string; error: string }[] = [];
  const unfinished: PlanimaSweepResult['unfinished'] = [];
  let unchanged = 0;
  for (const r of swept.results) {
    if (r.report) {
      synced.push(...r.report.changed);
      unchanged += r.report.unchanged.length;
      unfinished.push(...r.report.unfinished);
      failed.push(...r.report.failed);
      continue;
    }
    // Over the hop: one binding to a call, so an answer that lands nothing and has no more to come is one unchanged plan.
    if (!r.more && r.scopes.every((s) => s.land.length === 0)) unchanged += 1;
    for (const scope of r.scopes) {
      const sync = planimaSyncOfPages(scope.scopeId, scope.land as Parameters<typeof planimaSyncOfPages>[1]);
      if (sync) synced.push(sync);
    }
  }
  return { found: swept.found, synced: synced.filter((s) => landed.has(s.scopeId)), unchanged, unfinished, failed: [...failed, ...swept.failed] };
}

const PLANIMA: ConnectorRegistration = {
  provider: 'planima',
  grants: PLANIMA_CONNECTION_GRANTS,
  credentialHosts: (env) => credentialBindingsOf(planimaCredentialHosts(env.PLANIMA_API_BASE ? { apiBase: env.PLANIMA_API_BASE } : {})),
  // A pass stops after eight minutes (`PLANIMA_PASS_MS`), some 480 reads. Twelve a day spend at most
  // some 5,800 of Planima's 10,000 daily calls, whatever the plan's size, which leaves room for the
  // token's other users and connect-time probes.
  sweepEveryMinutes: 120,
  sweepPassMs: PLANIMA_PASS_MS,
  sweepNeverWaitedOut: true,
  inspector: (env) => ({
    ...placedProbes(env, planimaSpec(env)),
    bindScope: (h, row, target) => bindPlanimaScope(connectionBindingDoor(h, row.id, ofRow(row)), target),
    bindings: (h, row) => listPlanimaBindings(connectionBindingDoor(h, row.id, ofRow(row)).state),
    unbindScope: (h, row, scopeId) => unbindPlanimaScope(connectionBindingDoor(h, row.id, ofRow(row)).state, scopeId),
    activity: async (h, row) => planimaConnectionActivity(connectionBindingDoor(h, row.id, ofRow(row)).state),
    credential: async (h, row) =>
      planimaCredentialSummary((await openFirstPartyConnection(h, { tenantId: row.tenantId, vertical: row.vertical, provider: 'planima', connectionId: row.id }, { fetch: globalFetch, guard: guardFor(env, 'planima') })).secret),
  }),
  sweep: (env) => async (h, id, o) => sweepPlanima(env, h, id, o),
};

/**
 * WooCommerce (#3136): a store's products and orders, landed in the provider-neutral commerce shape
 * through the consuming vertical's own operation, and two writes back (a stock count, an order
 * completed) dispatched from events the vertical emits. The credential is the store's URL and a REST
 * API key (Read permission, or Read/Write for the writes), pasted into the dashboard's door; the URL is tenant
 * input, so the connector judges it before calling it (`storeBaseUrl`). `probeWooCommerceSecret`
 * tells a wrong address from a wrong key, and names the store the key reads.
 *
 * A connection is keyed on that store (#3219, `accountFromProbe`): a key for the same store rotates it
 * and keeps its cursors, a key for another store becomes a connection of its own, and each binding
 * records which (`accountOnBinding`). `prepareCandidate` pins each key to its store, which is what
 * refuses another store's key for a connection made before keying.
 */
/**
 * WooCommerce over the one call contract (D-73, #3377): its code is handed one opened connection per
 * call, in this process, and never the platform. Which connection a binding, a request or an
 * inspection opens (the store it records, a scope's own), the landing-key wait and the bindings are
 * the platform's (`keyedSweeper`, `keyedDispatch`, `keyedInspection`, `keyedBindings`), at the keys and
 * in the shape the connector wrote them before, so no row moved. Its cursor is written back only over
 * the binding the pass read (`syncWrite: 'swap'`), so a scope taken off while a pass ran stays off.
 */
const woocommerceSpec = (env: ConnectorEnv): KeyedConnectorSpec => ({
  provider: WOOCOMMERCE_PROVIDER,
  guard: guardFor(env, WOOCOMMERCE_PROVIDER),
  serve: (request, io) => runWooCommerceCall(request, io),
  syncWrite: 'swap',
  dispatch: { events: WOOCOMMERCE_DISPATCHED_EVENTS, connectionOf: woocommerceRequestedConnection },
});
const WOOCOMMERCE_BINDINGS = keyedBindings(WOOCOMMERCE_PROVIDER);
const asWooCommerce = (bindings: readonly unknown[]): WooCommerceBinding[] => bindings as WooCommerceBinding[];

const WOOCOMMERCE: ConnectorRegistration = {
  provider: WOOCOMMERCE_PROVIDER,
  grants: WOOCOMMERCE_CONNECTION_GRANTS,
  credentialHosts: (_env, secret) => credentialBindingsOf(woocommerceCredentialHosts(secret)),
  // An idle pass is three requests to the merchant's own server; a quarter of an hour keeps
  // orders fresh without polling a small shop's PHP every pass.
  sweepEveryMinutes: 15,
  // #3219: an app may hold a connection per store, so the sweep opens one by the store its binding
  // records.
  accountOnBinding: true,
  // #3201: a scope may connect its own shop, so a tenant's stores each receive only their own shop's
  // records. Every open names the owner: the binding records it, the inspector reads it off the row.
  scopeOwned: true,
  inspector: (env) => {
    const inspection = keyedInspection(woocommerceSpec(env), { fetch: globalFetch });
    return {
      // The key does not say which store it reads beyond the address it was pasted with, and the store
      // names itself: the connection is keyed on that, on every door a key comes in by.
      accountFromProbe: true,
      bindScope: (h, row, target) => WOOCOMMERCE_BINDINGS.bind(h, row, target),
      // Each with its health (#3241), which a scope's `listBindings` reads.
      bindings: async (h, row) => asWooCommerce(await WOOCOMMERCE_BINDINGS.list(h, row.id, ofRow(row))).map((b) => ({ ...b, health: woocommerceBindingHealth(b) })),
      unbindScope: (h, row, scopeId) => WOOCOMMERCE_BINDINGS.unbind(h, row.id, scopeId, ofRow(row)),
      probe: inspection.probe,
      activity: async (h, row) => woocommerceConnectionActivity(asWooCommerce(await WOOCOMMERCE_BINDINGS.list(h, row.id, ofRow(row)))),
      credential: async (h, row) => woocommerceCredentialSummary(await inspection.secret(h, row)),
      probeCandidate: inspection.probeCandidate,
      // Pins the key to its store. A key for another store than a connection made before #3219 holds
      // (no account ref) is refused here, before the store, with nothing stored.
      prepareCandidate: inProcessPrepare({ provider: WOOCOMMERCE_PROVIDER, guard: guardFor(env, WOOCOMMERCE_PROVIDER), serve: runWooCommerceCall }),
    };
  },
  // #3136 write-back: a vertical emits a stock or an order-completion request, and the dispatch writes
  // it through the store connection bound to the asking scope, then lands the record as it now stands.
  dispatch: (env, host) => keyedDispatch(woocommerceSpec(env), { host, fetch: globalFetch }),
  // #3530 step 6: the same write-back for a named environment's own shop, never production's.
  ownDispatch: (env, host) => keyedDispatch(woocommerceSpec(env), { host, fetch: globalFetch }, { own: true }),
  sweep: (env) => keyedSweeper(woocommerceSpec(env)),
};

/**
 * Shopify (#3136): a shop's products and orders, read-only, landed in the same provider-neutral
 * commerce shape as WooCommerce's, through the consuming vertical's own operation — so a vertical
 * takes either store's records through one landing operation. The credential is the shop and the
 * client ID and secret of a Dev Dashboard app installed on it, pasted into the dashboard's door; the
 * connector mints a short-lived token from them per pass and stores none. The shop must be a
 * `<handle>.myshopify.com` name (`shopDomain`), the one host Shopify serves its Admin API at.
 *
 * Shaped as WooCommerce's registration, for its reasons: a connection is keyed on the shop its probe
 * names (`accountFromProbe`, `accountOnBinding`), `prepareCandidate` stores the shop by its own
 * canonical name and refuses another shop's app on rotation, and a scope may own its shop's
 * connection (`scopeOwned`).
 *
 * Over the one call contract (D-73, #3377), on WooCommerce's platform half: its code is
 * handed one opened connection per call, in this process, and never the platform. Its cursor is
 * written back only over the binding the pass read (`syncWrite: 'swap'`), so a scope unbound while a
 * pass ran stays unbound.
 */
const shopifySpec = (env: ConnectorEnv): KeyedConnectorSpec => ({
  provider: SHOPIFY_PROVIDER,
  guard: guardFor(env, SHOPIFY_PROVIDER),
  serve: (request, io) => runShopifyCall(request, io),
  syncWrite: 'swap',
});
const SHOPIFY_BINDINGS = keyedBindings(SHOPIFY_PROVIDER);
const asShopify = (bindings: readonly unknown[]): ShopifyBinding[] => bindings as ShopifyBinding[];

const SHOPIFY: ConnectorRegistration = {
  provider: SHOPIFY_PROVIDER,
  grants: SHOPIFY_CONNECTION_GRANTS,
  credentialHosts: (_env, secret) => credentialBindingsOf(shopifyCredentialHosts(secret)),
  // An idle pass is a token mint and three small queries; a quarter of an hour matches WooCommerce.
  sweepEveryMinutes: 15,
  accountOnBinding: true,
  scopeOwned: true,
  inspector: (env) => {
    const inspection = keyedInspection(shopifySpec(env), { fetch: globalFetch });
    return {
      accountFromProbe: true,
      bindScope: (h, row, target) => SHOPIFY_BINDINGS.bind(h, row, target),
      bindings: async (h, row) => asShopify(await SHOPIFY_BINDINGS.list(h, row.id, ofRow(row))).map((b) => ({ ...b, health: shopifyBindingHealth(b) })),
      unbindScope: (h, row, scopeId) => SHOPIFY_BINDINGS.unbind(h, row.id, scopeId, ofRow(row)),
      probe: inspection.probe,
      activity: async (h, row) => shopifyConnectionActivity(asShopify(await SHOPIFY_BINDINGS.list(h, row.id, ofRow(row)))),
      credential: async (h, row) => shopifyCredentialSummary(await inspection.secret(h, row)),
      probeCandidate: inspection.probeCandidate,
      prepareCandidate: inProcessPrepare({ provider: SHOPIFY_PROVIDER, guard: guardFor(env, SHOPIFY_PROVIDER), serve: runShopifyCall }),
    };
  },
  sweep: (env) => keyedSweeper(shopifySpec(env)),
};

/**
 * The iCal connector (#3562): one calendar, read from its secret iCal address (Google Calendar,
 * Outlook, iCloud), landed in the provider-neutral `calendarEventChange` shape through the consuming
 * vertical's own operation. Read-only and poll-only: no dispatch, no callback, no consent round. The
 * credential is one field, the address, pasted into the dashboard's door.
 *
 * **The address is the credential.** It is bound to its own host, by `GET` (`icsCredentialHosts`,
 * D-81), and the binding names no path, since the token is in the path and a binding is shown, logged
 * and worded into a refusal. Every `fetch` the connector is handed goes through this deployment's
 * guard for it; no probe, sweep outcome, error or console read the connector answers carries it; and
 * the console's credential read names the host alone (`icsCredentialSummary`). The whole flow (saved
 * through the dashboard's door, tested, swept, revalidated, reset and reconnected) runs through this
 * registration on a synthetic feed in `test/ics-connection.test.ts`.
 *
 * On Shopify's platform half (D-73, #3377): its code is handed one opened connection per call, in
 * this process, and never the platform; its record of a scope's sweep is written back only over the
 * binding the pass read (`syncWrite: 'swap'`). A scope may hold a calendar of its own (`scopeOwned`).
 *
 * Unlike the stores, a connection is NOT keyed on what its probe names: Google's address names its
 * calendar, but an Outlook or iCloud feed often names none, and a keyed upsert refuses a credential
 * whose probe names no account. So there is one tenant connection per app (and one per scope that
 * holds its own), and a pasted address replaces the one before it, which is how a reset address is
 * reconnected.
 */
const icsSpec = (env: ConnectorEnv): KeyedConnectorSpec => ({
  provider: ICS_PROVIDER,
  guard: guardFor(env, ICS_PROVIDER),
  // The probes and the sweep, where `REMOTE_CONNECTORS` places them on the connector's script; every other call, and
  // each of these where it is not placed, is served here, as it always was.
  serve: placedSweepServe(env, icsScriptSpec(env), placedProbeServe(env, icsScriptSpec(env), (request, io) => runIcsCall(request, io))),
  syncWrite: 'swap',
});

/**
 * The iCal connector's script placement (D-73): the roles its own script serves are the connector's
 * (`ICS_SCRIPT_ROLES`: the two probes and a scope's sweep), `REMOTE_CONNECTORS` only selects them. A sweep
 * placed there lands through the door the router signs for the call (§5.1), in chunks the connector declares
 * (`ICS_SCRIPT_SWEEP`). Nothing is deployed: with no provider named, every call is served here as it always
 * was. The script's egress admits the one host the address names, read off the call.
 */
export const icsScriptSpec = (env: ConnectorEnv): ConnectorScriptSpec => ({
  provider: ICS_PROVIDER,
  script: { roles: ICS_SCRIPT_ROLES, sweep: ICS_SCRIPT_SWEEP },
  serve: (request, io) => runIcsCall(request, io),
  config: () => ({}),
  hosts: (request) => {
    const url = request?.role === 'probe-candidate' ? request.secret.url : request && 'connection' in request ? request.connection.secret.url : undefined;
    try {
      return url === undefined ? [] : [icsFeedUrl(url).host];
    } catch {
      return [];
    }
  },
  // A calendar that moved: the host its script says the request was sent on to is judged here, by the rules the pasted
  // address is, and never one of the platform's own domains. Nothing is stored; it holds for the call or the pass.
  hops: {
    admits: (host) => {
      // The spelling the egress compares: what icsFeedUrl would make of it is what it is, not a name that only becomes one.
      try {
        if (icsFeedUrl(`https://${host}/`).host !== host) return false;
      } catch {
        return false;
      }
      const own = [...parsePlatformBaseDomains((env as { PLATFORM_BASE_DOMAINS?: string }).PLATFORM_BASE_DOMAINS), ...parsePlatformBaseDomains((env as { SUBSTRAT_PLATFORM_DOMAINS?: string }).SUBSTRAT_PLATFORM_DOMAINS)];
      return !isPlatformHost(host, own);
    },
  },
  guard: guardFor(env, ICS_PROVIDER),
  bindings: bindingsFor(env, ICS_PROVIDER),
});
const ICS_BINDINGS = keyedBindings(ICS_PROVIDER);
const asIcs = (bindings: readonly unknown[]): IcsBinding[] => bindings as IcsBinding[];

const ICS: ConnectorRegistration = {
  provider: ICS_PROVIDER,
  grants: ICS_CONNECTION_GRANTS,
  credentialHosts: (_env, secret) => credentialBindingsOf(icsCredentialHosts(secret)),
  // An unchanged calendar is one conditional GET per bound scope, and the services refresh a secret
  // address's feed on their own schedule (Google's often hours behind), so polling faster than half
  // an hour buys nothing and re-downloads a changed feed whole more often.
  sweepEveryMinutes: 30,
  scopeOwned: true,
  inspector: (env) => {
    const inspection = keyedInspection(icsSpec(env), { fetch: globalFetch });
    return {
      bindScope: (h, row, target) => ICS_BINDINGS.bind(h, row, target),
      bindings: async (h, row) => asIcs(await ICS_BINDINGS.list(h, row.id, ofRow(row))).map((b) => ({ ...b, health: icsBindingHealth(b) })),
      unbindScope: (h, row, scopeId) => ICS_BINDINGS.unbind(h, row.id, scopeId, ofRow(row)),
      probe: inspection.probe,
      credential: async (h, row) => icsCredentialSummary(await inspection.secret(h, row)),
      probeCandidate: inspection.probeCandidate,
    };
  },
  sweep: (env) => keyedSweeper(icsSpec(env)),
};

/**
 * Stripe (#3189) — a vertical takes payments through its tenant's own Stripe account. The
 * credential is one restricted key, pasted into the dashboard's door; the probe names the account,
 * says whether it is live, and whether the key may register the webhook endpoint. The connection is
 * keyed on that account and mode (#3211, `accountFromProbe`): a key for the same one rotates it, a
 * key for another becomes a connection of its own, and each binding records which (`accountOnBinding`).
 *
 * The only connector with all three halves of the payment round trip: `checkout` opens a hosted
 * session inside the vertical's request (the relay), `callback` hears Stripe's webhook — signed
 * over the raw body, and only a hint, since the outcome is read back from Stripe — and `sweep`
 * re-reads every open session, so an account where the key may not register an endpoint is
 * complete, just slower. Outcomes land through the binding's operation as `paymentChange`.
 *
 * Over the one call contract (D-73, #3377): its preparation of a key (`inProcessPrepare`), its probes and
 * its bind are calls into `runStripeCall` in this process, the last two through `keyedInspection`, which opens the stored connection by the account it is
 * keyed on. A bind is refused before anything is opened while the connection does not hold the key in
 * the scope; the connector answers that a Stripe binding carries no options, and the platform keeps
 * the binding at the connector's key, in its shape (`keyedBindings`, as WooCommerce's and Shopify's).
 * The sweep is one `reconcile` call per checkout row, made over the connection the pass opened. With
 * `stripe` in `CONNECTOR_CHECKOUT_CALL` (unset everywhere), the checkout is one call of the contract's
 * `checkout` role (`firstPartyCheckout`), after the binding is read here, so an unbound scope is still
 * refused before the credential is opened; otherwise it is handed the connection's door, as before.
 * The webhook is no role of the contract (the call says why) and is handed one connection's door,
 * built here from the host and bound to the connection id, with a `fetch` bounded and recorded against
 * it, so the connector is never handed the host. Every row stays at its key, in its shape.
 */
function stripeOptions(env: ConnectorEnv): StripeConnectorOptions {
  return {
    fetch: globalFetch,
    ...(env.STRIPE_API_BASE ? { apiBase: env.STRIPE_API_BASE } : {}),
    // The webhook endpoint is registered under this worker's own origin; without it, poll-only.
    ...(env.PLATFORM_CP_URL ? { callbackBase: env.PLATFORM_CP_URL } : {}),
  };
}

const stripeSpec = (env: ConnectorEnv): KeyedConnectorSpec => ({
  provider: 'stripe',
  guard: guardFor(env, 'stripe'),
  serve: (request, io) => runStripeCall(request, { ...io, options: env.STRIPE_API_BASE ? { apiBase: env.STRIPE_API_BASE } : {} }),
});

const STRIPE_BINDINGS = keyedBindings('stripe');

const STRIPE: ConnectorRegistration = {
  provider: 'stripe',
  grants: STRIPE_CONNECTION_GRANTS,
  credentialHosts: (env) => credentialBindingsOf(stripeCredentialHosts(env.STRIPE_API_BASE ? { apiBase: env.STRIPE_API_BASE } : {})),
  // #3211: an app may hold a connection per Stripe account, so the sweep opens one by the account
  // its binding records.
  accountOnBinding: true,
  inspector: (env) => {
    // Each provider call of a probe is bounded, as a person is waiting on the form.
    const inspection = keyedInspection(stripeSpec(env), { fetch: deadlineFetch(globalFetch, STRIPE_PROBE_TIMEOUT_MS) });
    return {
      // The key does not say which account it reaches, and the probe does: the connection is keyed on
      // the account and mode it names, on every door a key comes in by.
      accountFromProbe: true,
      bindScope: (h, row, target) => inspection.bind(h, row, target),
      bindings: (h, row) => STRIPE_BINDINGS.list(h, row.id, ofRow(row)),
      unbindScope: (h, row, scopeId) => STRIPE_BINDINGS.unbind(h, row.id, scopeId, ofRow(row)),
      probe: inspection.probe,
      activity: async (h, row) => stripeConnectionActivity(connectionBindingDoor(h, row.id, ofRow(row)).state),
      credential: async (h, row) => stripeCredentialSummary(await inspection.secret(h, row)),
      probeCandidate: inspection.probeCandidate,
      // Pins the key to its account and mode. A key for another one than a connection made before
      // #3211 holds (no account ref) is refused here, before the store, with nothing stored.
      // Of what is stored, the call carries the account alone: the stored key never enters it.
      prepareCandidate: inProcessPrepare({
        provider: 'stripe',
        guard: guardFor(env, 'stripe'),
        previousFields: ['account'],
        config: (): Record<string, string> => (env.STRIPE_API_BASE ? { apiBase: env.STRIPE_API_BASE } : {}),
        serve: runStripeCall,
      }),
    };
  },
  // Each checkout row the pass reads is one `reconcile` call of the contract (#3377), made over the
  // connection the pass opened; one pass's options, so its calls share what the pass remembers. With
  // `stripe` in CONNECTOR_STATE_IN_CALL (unset everywhere), each call carries its checkout row and its
  // scope's binding, and its write of the row comes back as a compare-and-swap applied here. With `stripe`
  // in CONNECTOR_LANDING_IN_ANSWER too (unset everywhere), it is handed no door into its scope: it answers
  // what it lands and the rows it holds, and this process lands it once they still hold.
  sweep: (env) => async (h, id, o) => {
    const pass = stripeSweepPass(stripeOptions(env));
    const door = firstPartyConnectionDoor(h, id, 'stripe', { fetch: o.fetch, of: o.of, timeoutMs: STRIPE_SWEEP_TIMEOUT_MS, guard: guardFor(env, 'stripe') });
    // Carried, each landing re-reads its scope's binding from the live ledger just before it lands;
    // answered, the platform checks the rows the call holds instead.
    const calls = stripeReturnCalls(
      pass,
      landsByAnswer(env, 'stripe') ? { carried: true, answered: true } : carriesState(env, 'stripe') ? { carried: true, live: door.state } : {},
    );
    return sweepStripe(firstPartyPassReturnDoor(door, 'stripe', calls), pass, o.inactiveScopes);
  },
  checkout: (env) => async (h, row, scopeId, request) => {
    // One line per ask: which way it goes (`CONNECTOR_CHECKOUT_CALL`). Ids alone: never what is charged, to whom, or a page's address.
    const byCall = checksOutByCall(env, 'stripe');
    console.log(JSON.stringify({ substrat: 'stripe-checkout', way: byCall ? 'call' : 'door', connectionId: row.id, scopeId }));
    try {
      // The connection the relay chose, opened by the account it is keyed on and refused if it is not this one.
      const door = firstPartyConnectionDoor(h, row.id, 'stripe', { fetch: globalFetch, of: ofRow(row), timeoutMs: STRIPE_CHECKOUT_TIMEOUT_MS, guard: guardFor(env, 'stripe') });
      const at = { tenantId: row.tenantId, vertical: row.vertical, externalAccountRef: row.externalAccountRef };
      if (byCall) {
        // Read before the credential is opened, as the door path does: an unbound scope reaches nothing.
        if (!(await STRIPE_BINDINGS.read(h.admin, door.connectionId, scopeId, ofRow(row)))) {
          throw new ConnectionRelayError(`connection ${door.connectionId} is not bound to this scope, so a payment would have nowhere to land; bind it first`, 409);
        }
        const { reference, currency, lines, successUrl, cancelUrl, customerEmail, expiresInMinutes } = request;
        const checkout = { reference, currency, lines, successUrl, cancelUrl, ...(customerEmail !== undefined ? { customerEmail } : {}), ...(expiresInMinutes !== undefined ? { expiresInMinutes } : {}) };
        return await firstPartyCheckout({ connectionId: door.connectionId, open: () => door.open(at) }, 'stripe', { scopeId, checkout }, stripeCheckoutCalls(stripeOptions(env)));
      }
      return await createStripeCheckout({ connectionId: door.connectionId, state: door.state, open: () => door.open(at) }, scopeId, request, stripeOptions(env));
    } catch (err) {
      if (err instanceof ConnectionRelayError) throw err;
      if (err instanceof StripeCheckoutRefusal) throw new ConnectionRelayError(err.message, err.status);
      // Stripe or the network: staff's log has the status, type and code, the answer none of them.
      console.error('stripe-checkout: failed', { connectionId: row.id, scopeId, ...failureFacts(err) });
      throw new ConnectionRelayError('Stripe did not answer the checkout; ask again in a moment', 503);
    }
  },
  callback: {
    route: STRIPE_CALLBACK_ROUTE,
    handle: async (env, host, ref, request) => {
      const named = await callbackConnection(host, ref.connectionId);
      if ('reason' in named) return { accepted: false, reason: named.reason };
      const door = firstPartyConnectionDoor(host, named.id, 'stripe', { fetch: globalFetch, of: named.of, timeoutMs: STRIPE_CALLBACK_TIMEOUT_MS, guard: guardFor(env, 'stripe') });
      const outcome = await handleStripeCallback(
        door,
        { token: ref.token ?? '' },
        { body: request.body, signature: request.headers.get('Stripe-Signature') },
        stripeOptions(env),
      );
      if (!outcome.accepted) return { accepted: false, reason: outcome.reason };
      const { eventId, type, checkoutId, status, landed } = outcome.result;
      return { accepted: true, log: `${eventId} ${type}: ${checkoutId ?? 'not a checkout'}${status ? ` ${status}` : ''}${landed ? ', landed' : ''}` };
    },
  },
};

/**
 * D-88 (#3186): a team's card on file, opened through the billing app's own Stripe connection (the
 * one `billing-card.ts` in control-plane-api finds). Each call opens the connection the way the
 * checkout does, by the account it is keyed on, and answers a connector refusal as its status. A failure
 * of Stripe or the network is logged by its status, type and code ({@link failureFacts}).
 */
export function stripeBillingCardDoors(env: ConnectorEnv): BillingCardDoors {
  const through = async <T>(what: string, h: Parameters<PaymentCheckout>[0], row: Parameters<PaymentCheckout>[1], scopeId: string, run: (door: StripeConnectionDoor) => Promise<T>): Promise<T> => {
    try {
      const door = firstPartyConnectionDoor(h, row.id, 'stripe', { fetch: globalFetch, of: ofRow(row), timeoutMs: STRIPE_CHECKOUT_TIMEOUT_MS, guard: guardFor(env, 'stripe') });
      const at = { tenantId: row.tenantId, vertical: row.vertical, externalAccountRef: row.externalAccountRef };
      return await run({ connectionId: door.connectionId, state: door.state, open: () => door.open(at) });
    } catch (err) {
      if (err instanceof ConnectionRelayError) throw err;
      if (err instanceof StripeCheckoutRefusal) throw new ConnectionRelayError(err.message, err.status);
      console.error(`stripe-card: ${what} failed`, { connectionId: row.id, scopeId, ...failureFacts(err) });
      throw new ConnectionRelayError('Stripe did not answer; ask again in a moment', 503);
    }
  };
  return {
    setup: (h, row, scopeId, request) =>
      through('setup', h, row, scopeId, (door) => createStripeCardSetup(door, scopeId, request, stripeOptions(env))),
    portal: (h, row, scopeId, request) => through('portal', h, row, scopeId, (door) => openStripeCardPortal(door, scopeId, request, stripeOptions(env))),
    refresh: (h, row, scopeId, holder) =>
      through('refresh', h, row, scopeId, async (door) => {
        const change = await refreshStripeCard(door, scopeId, holder, stripeOptions(env));
        return change ? { hasCard: change.hasCard } : null;
      }),
    charge: (h, row, scopeId, request) =>
      through('charge', h, row, scopeId, async (door) => {
        const charged = await chargeStripeOverage(door, scopeId, request, stripeOptions(env));
        return { invoiceId: charged.invoiceId, already: charged.already, live: charged.live };
      }),
    // The connection's own record, read from its state: nothing is opened, so a connection the billing
    // app has moved off still answers.
    chargeRecords: (h, row, holder, period) =>
      stripeOverageRecords(firstPartyConnectionDoor(h, row.id, 'stripe', { fetch: globalFetch, of: ofRow(row), timeoutMs: STRIPE_CHECKOUT_TIMEOUT_MS, guard: guardFor(env, 'stripe') }).state, holder, period),
  };
}

/**
 * Bolagsverket (#2855): organisation-number validation over the free value-datasets API. The
 * credential is the tenant's own client id and secret, pasted into the dashboard's door, so
 * the provider's 60-a-minute limit is metered per tenant. No consent round and no callback. The
 * probes mint a token and ping; the token names no account, so a probe reports the environment
 * and the granted scopes.
 *
 * The dispatch is the lookup: a vertical emits `bolagsverket.organisation-lookup-requested`, and
 * the dispatch looks the number up with the tenant's connection and lands the answer through the
 * operation the vertical's `connections` landing declares, as the connection. It lands from the
 * dispatch rather than from a sweep, so the answer arrives with the router's drain kick instead of
 * at the next 15-minute pass. The landing pass grants the declared key and binds each install with
 * the binding verbs below, as it does Planima's.
 *
 * #3530 step 6: a named environment given connections of its own looks numbers up through a
 * Bolagsverket connection its scope owns (`environmentOwned`, `ownDispatch`), never the tenant's,
 * which is production's. The scope binds that connection through the binding relay, under an
 * on-request landing its running version declares, and its answers land in that scope alone.
 */
function bolagsverketConfig(env: ConnectorEnv): BolagsverketConfig {
  return {
    environment: env.BOLAGSVERKET_ENV === 'test' ? 'test' : 'prod',
    ...(env.BOLAGSVERKET_TOKEN_URL ? { tokenUrl: env.BOLAGSVERKET_TOKEN_URL } : {}),
    ...(env.BOLAGSVERKET_API_BASE ? { apiBase: env.BOLAGSVERKET_API_BASE } : {}),
  };
}

/**
 * Bolagsverket over the one call contract (D-73, #3377): its code is handed one connection per call
 * and never the platform. Its probes and its dispatch are calls the control plane makes into
 * `runBolagsverketCall`, in this process, or for the probes through `substrat-connector-bolagsverket`
 * with `bolagsverket` in `REMOTE_CONNECTORS` (docs/rfc/connector-scripts.md, a TEST-only pilot). A
 * dispatch (the lookup) runs here unless `CONNECTOR_DISPATCH_HOP` names it too (D-73's TEST pilot, set
 * nowhere): then the script answers what it lands and this process lands it (`placedDispatch`). It
 * carries the environment's configuration in the call, as a probe does, rather than having it handed beside.
 */
function bolagsverketSpec(env: ConnectorEnv): ConnectorScriptSpec {
  const config = bolagsverketConfig(env);
  return {
    provider: BOLAGSVERKET_PROVIDER,
    // D-73: the one connector with a script of its own, `substrat-connector-bolagsverket`; the roles are the script's.
    script: { roles: BOLAGSVERKET_SCRIPT_ROLES },
    events: [BOLAGSVERKET_LOOKUP_REQUESTED],
    serve: async (request, io) => {
      // No `rethrow`: a failed call answers its status and who refused (#3377), which the
      // dispatch and the probes rethrow as the drain reads them. No `config` beside the call either:
      // every call carries the environment's own, the dispatch included.
      const answer = await runBolagsverketCall(request, { fetch: io.fetch, ...(io.scope ? { scope: io.scope } : {}) });
      if (answer.status !== 200) throw new Error(answer.body.error);
      return answer.body;
    },
    config: () => bolagsverketCallConfig(config),
    hosts: () => bolagsverketEgressHosts(config),
    guard: guardFor(env, BOLAGSVERKET_PROVIDER),
    // B16: what an enforced probe carries to the script, which enforces it there.
    bindings: bindingsFor(env, BOLAGSVERKET_PROVIDER),
  };
}

/**
 * Where a Bolagsverket connection's lookups land, held by the platform: the same key and the same
 * row the connector wrote itself before #3377.
 */
const BOLAGSVERKET_BINDINGS = platformBindings(BOLAGSVERKET_PROVIDER);

/**
 * Bolagsverket's lookup, production's or (`own`, #3530 step 6) a named environment's through a
 * connection its scope owns. The binding is read for the opened connection and the delivering scope,
 * and the answer lands through that connection into that scope, so an environment's lookup lands in
 * its own scope alone.
 */
function bolagsverketDispatch(env: ConnectorEnv, host: ScopeHost, opts?: { own: true }): ConnectorHandler {
  return placedDispatch(bolagsverketSpec(env), {
    bindings: BOLAGSVERKET_BINDINGS,
    config: true,
    scope: (id, scope, of) => host.getConnectorScope(connectionId.parse(id), scopeId.parse(scope), of),
    ...(opts?.own ? { own: true as const } : {}),
    // D-73's TEST pilot: the lookup on its script (`CONNECTOR_DISPATCH_HOP`) or timed both ways
    // (`CONNECTOR_HOP_TIMING`), both set in no environment; otherwise it runs here, as before.
    env,
  });
}

/**
 * The credential summary and the bindings are the platform's own state, with no provider call, so
 * they stay here whatever the placement; so does the sweep, which calls nothing.
 */
const BOLAGSVERKET: ConnectorRegistration = {
  provider: BOLAGSVERKET_PROVIDER,
  grants: BOLAGSVERKET_CONNECTION_GRANTS,
  credentialHosts: (env) => credentialBindingsOf(bolagsverketCredentialHosts(bolagsverketConfig(env))),
  inspector: (env) => ({
    ...placedProbes(env, bolagsverketSpec(env)),
    credential: async (h, row) => {
      const open = await h.admin.openConnection(tenantId.parse(row.tenantId), row.vertical, BOLAGSVERKET_PROVIDER);
      if (!open) throw new Error(`no live 'bolagsverket' connection for tenant ${row.tenantId} / app '${row.vertical}'`);
      return bolagsverketCredentialSummary(open.secret);
    },
    bindScope: async (h, row, target) => {
      // #3530 step 6: an environment's own connection lands in its own scope alone.
      if (row.ownerScopeId && row.ownerScopeId !== target.scopeId) {
        throw new Error(`connection ${row.id} is scope ${row.ownerScopeId}'s own, and binds that scope alone, not ${target.scopeId}`);
      }
      return BOLAGSVERKET_BINDINGS.bind(h, row.id, target, ofRow(row));
    },
    bindings: (h, row) => BOLAGSVERKET_BINDINGS.list(h, row.id, ofRow(row)),
    unbindScope: (h, row, scopeId) => BOLAGSVERKET_BINDINGS.unbind(h, row.id, scopeId, ofRow(row)),
  }),
  environmentOwned: true,
  dispatch: (env, host) => bolagsverketDispatch(env, host),
  // #3530 step 6: the same lookup for a named environment's scope, through its own connection alone.
  ownDispatch: (env, host) => bolagsverketDispatch(env, host, { own: true }),
  sweep: () => sweepBolagsverket,
};

/** The half of a Microsoft 365 credential made with nothing asked of Microsoft, its refusal in the connector's words. No call of the contract. */
async function microsoft365PreparedOffline(env: ConnectorEnv, candidate: Record<string, string>, previous: Record<string, string> | undefined) {
  const fetch: FetchLike = () => Promise.reject(new Error('answered from a recording: Microsoft is not asked'));
  try {
    return await prepareMicrosoft365({ ...microsoft365Options(env), fetch, commonName: MICROSOFT365_CERTIFICATE_NAME })(candidate, previous);
  } catch (err) {
    if (err instanceof Microsoft365CertificateRefusal) throw new ConnectionRelayError(err.message, err.status);
    throw err;
  }
}

/**
 * Microsoft 365 (#2100) — a tenant's own mailbox, as a `MailSender` behind the email relay
 * (#2098), and one Teams channel's folder of its SharePoint site (#2101). App-only Graph in the
 * tenant's directory; no callback, no consent round (the app registration is the tenant's, so the
 * credential is typed into the door).
 *
 * `prepareCandidate` is what makes the certificate path work: with no client secret it
 * generates this connection's keypair on the plane, before the probe, and keeps it across an
 * edit — so the private key is made where it is sealed and the tenant only ever handles the
 * certificate. The connection is saved before the tenant can upload that certificate, which is
 * why the connector reports "not on the app registration yet" as inconclusive. It also rotates
 * the certificate: within 30 days of its end it mints a successor beside it, and promotes the
 * successor on a later save once Entra accepts it (`prepareMicrosoft365`). Or it takes the owner's
 * own pair (#3281): checked to be one RSA key and its certificate, sealed as a generated pair is,
 * and never rotated by the platform.
 *
 * The channel folder is a binding (`bindScope`): the folder's drive path, resolved to its item id
 * when bound. Writes are a dispatch of `microsoft365.channel-files-requested`; reads are the
 * sweep, following the drive's change feed and landing what is in the folder through the
 * binding's operation.
 *
 * Over the one call contract (D-73, #3377), in this process: the preparation (`inProcessPrepare`), the
 * probes and the file writes are calls into `runMicrosoft365Call`, and every call carries the deployment's configuration (its
 * sign-in and Graph host overrides) in the call, the write's dispatch included. A probe carries the
 * connection's mail-verified rows as its state; a write is handed the connection's state live and
 * the event's attachments as streams, which no hop carries. Binding a folder resolves it with a
 * `bind` call (`placedBind`), which records each use as it settles; the binding door records the
 * binding at its key. The sweep is one `sweep` call per bound scope (`sweepMicrosoft365`), carrying the
 * same configuration. A send is a `send` call (`placedSend`), made on the connection the email relay
 * chose, carrying the message and the same configuration, with the attachments' bytes, the connection's
 * state and the use recorder handed beside it. Every row keeps its key and shape.
 */
function microsoft365Spec(env: ConnectorEnv): ConnectorScriptSpec {
  return {
    provider: MICROSOFT365_PROVIDER,
    // No `events`: a delivery of any other type fails as it always did, rather than passing quietly.
    probeState: MAIL_VERIFIED_PREFIX,
    serve: (request, io) =>
      runMicrosoft365Call(request, {
        fetch: io.fetch,
        // No configuration beside the call: a probe, a bind and the write's dispatch each carry it (#3377).
        ...(io.state ? { state: io.state } : {}),
        ...(io.delivery ? { delivery: { openAttachmentStream: io.delivery.openAttachmentStream } } : {}),
        ...(io.recordUse ? { recordUse: io.recordUse } : {}),
        ...(io.mail ? { mailAttachments: io.mail.attachments } : {}),
        // No `rethrow`: a failed call answers its status, who refused and a throttle's wait (#3377), which
        // each caller rebuilds as the error it reads (`ConnectorCallFailed`).
      }),
    config: () => microsoft365CallConfig(microsoft365Options(env)),
    hosts: () => [
      new URL(env.MICROSOFT365_LOGIN_BASE ?? 'https://login.microsoftonline.com').hostname,
      new URL(env.MICROSOFT365_GRAPH_BASE ?? 'https://graph.microsoft.com').hostname,
    ],
    guard: guardFor(env, MICROSOFT365_PROVIDER),
  };
}

/** The live connection a row names, opened as the connector is handed it: refused if it is not that one. */
const openMicrosoft365 = (
  env: ConnectorEnv,
  h: ScopeHost,
  row: { id: string; tenantId: string; vertical: string },
  /**
   * #3530 step 6: open a scope's own connection as that scope's (an environment's mail sender). Absent,
   * the tenant's, as every caller before it opened.
   */
  ownerScopeId: string | null = null,
) =>
  openFirstPartyConnection(
    h,
    { tenantId: row.tenantId, vertical: row.vertical, provider: MICROSOFT365_PROVIDER, connectionId: row.id, ownerScopeId },
    { fetch: globalFetch, timeoutMs: 15_000, guard: guardFor(env, MICROSOFT365_PROVIDER) },
  );

/**
 * Microsoft 365's channel-file writes, production's or (`own`, #3530 step 6) a named environment's
 * through a connection its scope owns. The request is judged before anything is opened, as the
 * connector always did: a refused event costs no read. The folder written to is the binding the opened
 * connection holds for the delivering scope, so an environment's write lands in its own folder alone.
 */
function microsoft365Dispatch(env: ConnectorEnv, opts?: { own: true }): ConnectorHandler {
  // `config`: the write carries the deployment's host overrides in the call, as Bolagsverket's lookup does (#3377).
  const placed = placedDispatch(microsoft365Spec(env), { delivery: true, config: true, ...(opts?.own ? { own: true as const } : {}) });
  return async (ctx, event) => {
    if (event.type === MICROSOFT365_FILES_EVENT) microsoft365FilesRequestOf(event);
    await placed(ctx, event);
  };
}

/** The reader of a scope's reach for Microsoft 365's sweep: a door's own read, never recorded as an access. */
const MICROSOFT365_SWEEP_ACTOR = platformActorId.parse('01JZ00000000000000000000MS');

const MICROSOFT365: ConnectorRegistration = {
  provider: 'microsoft365',
  grants: MICROSOFT365_CONNECTION_GRANTS,
  credentialHosts: (env) => credentialBindingsOf(microsoft365CredentialHosts(env.MICROSOFT365_LOGIN_BASE ? { loginBase: env.MICROSOFT365_LOGIN_BASE } : {})),
  inspector: (env) => ({
    ...placedProbes(env, microsoft365Spec(env)),
    bindScope: (h, row, target) => {
      if (!target.folder) throw new Error('a Microsoft 365 binding names the channel folder');
      // #3530 step 6: an environment's own connection writes into its own scope's folder alone.
      if (row.ownerScopeId && row.ownerScopeId !== target.scopeId) {
        throw new Error(`connection ${row.id} is scope ${row.ownerScopeId}'s own, and binds that scope alone, not ${target.scopeId}`);
      }
      // Each provider call of the folder lookup is bounded, as a person is waiting on the form.
      const bind = placedBind(microsoft365Spec(env), { timeoutMs: 15_000 });
      return bindMicrosoft365Scope(
        { ...connectionBindingDoor(h, row.id, ofRow(row)), folder: async (path) => microsoft365FolderOf(await bind(h, row, target.scopeId, { folder: path })) },
        { ...target, folder: target.folder, connectionId: row.id },
        microsoft365Options(env),
      );
    },
    bindings: (h, row) => listMicrosoft365Bindings(connectionBindingDoor(h, row.id, ofRow(row)).state),
    unbindScope: (h, row, scopeId) => unbindMicrosoft365Scope(connectionBindingDoor(h, row.id, ofRow(row)).state, scopeId),
    credential: async (h, row) => {
      const conn = await openMicrosoft365(env, h, row);
      return microsoft365CredentialSummary(conn.secret, conn.state);
    },
    // #3281: an owner's own pair the connector will not store (not their key's certificate, an
    // encrypted key, …) is a 422 in the connector's words, which never quote what was given.
    // The sign-in here checks the candidate merged over what is stored, so the guard watches both.
    prepareCandidate: inProcessPrepare({
      provider: MICROSOFT365_PROVIDER,
      guard: guardFor(env, MICROSOFT365_PROVIDER),
      guardsStored: true,
      config: () => microsoft365CallConfig(microsoft365Options(env)),
      serve: runMicrosoft365Call,
    }),
    // D-93 Q4: the keypair with no sign-in, without which the connector refuses before its first call. A
    // successor waiting for Entra's word is never promoted here.
    prepareOffline: (candidate, previous) => microsoft365PreparedOffline(env, candidate, previous),
    certificate: async (h, row) => microsoft365Certificate((await openMicrosoft365(env, h, row)).secret),
  }),
  environmentOwned: true,
  dispatch: (env) => microsoft365Dispatch(env),
  // #3530 step 6: the same write for a named environment's scope, through its own connection alone.
  ownDispatch: (env) => microsoft365Dispatch(env, { own: true }),
  // Each request of a pass is bounded by SYNC_TIMEOUT_MS: a file at the size cap must download. The
  // tenant's connection opens as before; an environment's own opens for the scope its binding names,
  // while that scope may make effects (#3530 step 6). Over the contract (#3377): one `sweep` call per
  // bound scope, carrying the deployment's sign-in and Graph hosts in its `config`.
  sweep: (env) => async (h, id, o) => sweepMicrosoft365(env, h, id, o),
  mail: (env) => {
    const mail = microsoft365Mail();
    // Each provider call of a send is bounded, as it always was. Over the contract (#3377): a `send` call.
    const send = placedSend(microsoft365Spec(env), { timeoutMs: 15_000, env });
    return {
      // An environment's own connection answers its own addresses (#3530 step 6): the relay asks only
      // that scope's own connections for that scope's mail, so the row's owner is the one to open as.
      senders: async (h, connection) => mail.senders((await openMicrosoft365(env, h, connection, connection.ownerScopeId ?? null)).secret),
      send: (h, connection, message) => send(h, connection, message),
    };
  },
};

/**
 * Inbound mail (#2611) — a scope's address on the platform's receiving subdomain. Each address is
 * its own connection, minted by the platform when a scope asks (`/internal/mail-in/address`, the
 * dashboard), so there is no door and no credential. Email Routing hands each message to the
 * `email()` handler, which accepts or refuses it at SMTP time; this sweep is the retry floor for
 * deliveries that did not land straight after accept. No dispatch: nothing in a scope sends
 * through an address.
 */
const MAIL_IN: ConnectorRegistration = {
  provider: 'mail-in',
  grants: MAIL_IN_CONNECTION_GRANTS,
  credentialHosts: () => credentialBindingsOf(MAIL_IN_CREDENTIAL_HOSTS),
  minted: true,
  // #3377: the probes are contract calls in this process, each handed the one address's state; the
  // sweep is no role of the contract and is handed that address's door. Never the host.
  inspector: () => mailInProbes(),
  sweep: (env) => async (h, id, o) => sweepMailIn(mintedConnectionDoor(h, id, o.of), mailInInboundDeps(env)),
};

/**
 * Loopback mail (#3530 step 6, D-83): a test deployment's mail connection that delivers to this
 * worker's log (`loopback-mail.ts`), so an environment's own connection and its own mail can be
 * proven with no external mail account. `environmentOwned`: the scope of a named environment given
 * connections of its own may hold one as its own, which reconciles that scope when it is stored.
 * Sends nothing anywhere, so it carries no grant and its one field is bound to no host; its sweep has
 * nothing to poll. Refused outright where `LOOPBACK_MAIL` is not `on` (production).
 */
const openLoopback = async (h: ScopeHost, row: Connection): Promise<Readonly<Record<string, unknown>>> =>
  (
    await openKeyedConnection(h.admin, LOOPBACK_MAIL_PROVIDER, row.tenantId, row.vertical, {
      account: row.externalAccountRef,
      owner: row.ownerScopeId,
      expected: connectionId.parse(row.id),
      // Nothing is sent with it here.
      recorded: true,
    })
  ).secret as Readonly<Record<string, unknown>>;

const LOOPBACK_MAIL: ConnectorRegistration = {
  provider: LOOPBACK_MAIL_PROVIDER,
  grants: [],
  credentialHosts: () => credentialBindingsOf({ addresses: { hosts: [] } }),
  testOnly: true,
  environmentOwned: true,
  inspector: (env) => ({
    probeCandidate: async (secret) => loopbackProbe(env, secret),
    probe: async (h, row) => loopbackProbe(env, await openLoopback(h, row)),
  }),
  sweep: () => async () => ({ found: 0 }),
  mail: (env) => loopbackMailSender(env, openLoopback),
};

/**
 * Microsoft 365's sweep over the one call contract (D-73, #3377): every bound scope swept with one call of
 * the `sweep` role, opened where that scope's binding says the connection lives (the tenant's, or a named
 * environment's scope's own while it may make effects) and carrying the deployment's configuration in the
 * call, with nothing of it handed beside. What no hop carries is handed beside it, in this process: the
 * connection's state live, the call's scope and its attachments, and the unrecorded egress with the use
 * recorder. One scope failing never stops another, and the pass answers what it always answered.
 */
async function sweepMicrosoft365(env: ConnectorEnv, h: ScopeHost, id: string, { fetch, of, inactiveScopes }: SweepIo): Promise<Microsoft365SweepResult> {
  const door = environmentOwnableConnectionDoor(h, id, MICROSOFT365_PROVIDER, {
    fetch,
    of,
    timeoutMs: SYNC_TIMEOUT_MS,
    guard: guardFor(env, MICROSOFT365_PROVIDER),
    actor: MICROSOFT365_SWEEP_ACTOR,
  });
  const swept = await sweepFirstPartyScopes<{ sync: Microsoft365SyncResult }>(door, MICROSOFT365_PROVIDER, {
    scopes: microsoft365BoundScopes,
    inactiveScopes,
    binding: microsoft365ScopeBinding,
    config: microsoft365CallConfig(microsoft365Options(env)),
    serve: (request, io) => runMicrosoft365Call(request, io),
  });
  return { found: swept.found, synced: swept.results.map((r) => r.sync), failed: swept.failed };
}

/** A `bind` call's answer, read as the folder it resolved. */
function microsoft365FolderOf(options: Record<string, unknown>): { folder: string; driveId: string; folderItemId: string } {
  const { folder, driveId, folderItemId } = options;
  if (typeof folder !== 'string' || typeof driveId !== 'string' || typeof folderItemId !== 'string') {
    throw new Error('the microsoft365 connector answered a binding that does not name a resolved folder');
  }
  return { folder, driveId, folderItemId };
}

function microsoft365Options(env: ConnectorEnv) {
  return {
    fetch: globalFetch,
    ...(env.MICROSOFT365_LOGIN_BASE ? { loginBase: env.MICROSOFT365_LOGIN_BASE } : {}),
    ...(env.MICROSOFT365_GRAPH_BASE ? { graphBase: env.MICROSOFT365_GRAPH_BASE } : {}),
  };
}

/**
 * Every connector this control plane operates. **Adding one is adding one entry here**
 * — the inspector map, the drain handlers, the sweeper map, the declared grants and the
 * callback routes in `worker.ts` are all derived from this array.
 */
export const CONNECTORS: readonly ConnectorRegistration[] = [SCRIVE, FORTNOX, PLANIMA, WOOCOMMERCE, SHOPIFY, ICS, STRIPE, BOLAGSVERKET, MICROSOFT365, MAIL_IN, LOOPBACK_MAIL];

/**
 * The `{ provider → inspector }` shape `control-plane-api` and the relay both take. A `scopeOwned`
 * registration's inspector says so (#3201), so the inspection routes open a scope's own row through it.
 */
export function connectionInspectorsFor(env: ConnectorEnv): Record<string, ConnectionInspector> {
  return Object.fromEntries(
    CONNECTORS.map((c) => {
      const inspector: ConnectionInspector = { ...c.inspector(env), credentialHosts: credentialHostsOf(env, c) };
      return [c.provider, c.scopeOwned ? { ...inspector, scopeOwned: true as const } : inspector];
    }),
  );
}

/**
 * D-81 (#3640): where a connection's credential may be sent, as the console shows it: the
 * registration's `credentialHosts` for this deployment, read for the row's own credential (a store's
 * binding names that store), opened as every call opens it, and whether this environment enforces it.
 */
function credentialHostsOf(env: ConnectorEnv, c: ConnectorRegistration): NonNullable<ConnectionInspector['credentialHosts']> {
  return async (h, row) => {
    const open = await openKeyedConnection(h.admin, c.provider, row.tenantId, row.vertical, {
      account: row.externalAccountRef,
      owner: row.ownerScopeId,
      expected: connectionId.parse(row.id),
      // Nothing is sent with it here.
      recorded: true,
    });
    const secret = Object.fromEntries(Object.entries(open.secret as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'));
    return {
      // D-81: every provider's binding is enforced; the field stays for the console that reads it.
      enforced: true,
      fields: Object.entries(c.credentialHosts(env, secret)).map(([field, binding]) => ({ field, ...binding })),
      unbound: [],
    };
  };
}

/**
 * #2732: whether a scope may hold its own connection of `provider`: a vertical-defined provider
 * (its connector call opens the row it is handed, owner and all), or a registration that says so.
 * WooCommerce does (#3201).
 */
export function scopeOwnable(provider: string): boolean {
  return isVerticalConnectorProvider(provider) || CONNECTORS.some((c) => c.provider === provider && c.scopeOwned);
}

/**
 * #3530 step 6: whether the scope of a named environment given connections of its own may hold its own
 * connection of `provider` although an install's may not (`environmentOwned`). Scrive, Microsoft 365 and
 * Bolagsverket.
 */
export function environmentOwnable(provider: string): boolean {
  return CONNECTORS.some((c) => c.provider === provider && c.environmentOwned);
}

/** The `{ provider → sweeper }` shape `runPlatformSweep` takes. */
export function connectorSweepersFor(env: ConnectorEnv) {
  return Object.fromEntries(CONNECTORS.map((c) => [c.provider, c.sweep(env)]));
}

/** Provider poll intervals, from the same registrations as their sweepers. */
export function connectorSweepEveryMinutesFor(): Record<string, number> {
  return Object.fromEntries(CONNECTORS.flatMap((c) => c.sweepEveryMinutes ? [[c.provider, c.sweepEveryMinutes]] : []));
}

/**
 * The active time a day a provider's declarations ask for, or undefined where they declare no pass
 * length: a full pass at every turn of its cadence, and one to spare. The connection's object never
 * allows less than its default (`connection-sweep-do.ts`).
 */
export function connectorSweepDailyActiveMsFor(provider: string): number | undefined {
  const c = CONNECTORS.find((x) => x.provider === provider);
  if (!c?.sweepPassMs || !c.sweepEveryMinutes) return undefined;
  return (Math.ceil((24 * 60) / c.sweepEveryMinutes) + 1) * c.sweepPassMs;
}

/** The providers whose failing sweeps are never waited out, from the same registrations. */
export function connectorSweepNeverWaitedOutFor(): ReadonlySet<string> {
  return new Set(CONNECTORS.filter((c) => c.sweepNeverWaitedOut).map((c) => c.provider));
}

/**
 * The `{ provider → binder }` shape `runPlatformSweep`'s `connectionLandings` takes (#2316): the
 * same `bindScope` and `bindings` the staff binding door calls, so a binding a vertical declares is
 * written by the code a person's would be, refused on the same missing key, and validated by the
 * same options schema. A provider whose inspector binds nothing is absent, and its connections are
 * never bound from a declaration.
 */
export function connectionBindersFor(env: ConnectorEnv): Record<string, ConnectionBinder> {
  return Object.fromEntries(
    CONNECTORS.flatMap((c) => {
      const inspector = c.inspector(env);
      const { bindScope, bindings } = inspector;
      if (!bindScope || !bindings) return [];
      const options = connectionBindingOptions(c.provider);
      const binder: ConnectionBinder = {
        list: (h, row) => bindings(h, row),
        bind: (h, row, target) => bindScope(h, row, target as Parameters<typeof bindScope>[2]),
        ...(inspector.unbindScope ? { unbind: inspector.unbindScope } : {}),
        // #3221: a provider that takes payments lands each install through ONE connection, since a
        // checkout goes through the one bound there: the pass never adds a second, and the tenant's
        // door chooses which.
        ...(c.checkout ? { exclusive: true as const } : {}),
        ...(['fortnox', 'planima', 'woocommerce', 'shopify', 'ics', 'stripe', 'bolagsverket'].includes(c.provider)
          ? {
              bindBeforeGrant: (h: ScopeHost, row: Parameters<typeof bindScope>[1], target: Parameters<typeof bindScope>[2]) =>
                bindScope(h, row, { ...target, grantPreflighted: true } as Parameters<typeof bindScope>[2]),
            }
          : {}),
        options: (raw, current) => {
          if (c.provider === 'fortnox') {
            const parsed = options.parse(raw ?? {}) as {
              kind?: 'ledger' | 'supplier-invoice';
              form?: 'summary' | 'sie';
              years?: 'all' | number;
              firstPass?: 'all' | number;
              writeback?: { read: string; record: string };
            };
            // An option the binding holds and the call leaves out is kept, as every other provider's
            // merge keeps it. Kind is not: a kind left out is `ledger`, and a change of kind is refused.
            const held = current as
              | { form?: 'summary' | 'sie'; years?: 'all' | number; firstPass?: 'all' | number; writeback?: { read: string; record: string } }
              | undefined;
            const ledger = (parsed.kind ?? 'ledger') === 'ledger';
            const form = parsed.form ?? (ledger ? held?.form : undefined);
            const next = {
              kind: parsed.kind,
              form,
              years: parsed.years ?? (form === 'sie' ? held?.years : undefined),
              firstPass: parsed.firstPass ?? (ledger ? undefined : held?.firstPass),
              writeback: parsed.writeback ?? (ledger ? undefined : held?.writeback),
            };
            const refusal = bindingOptionsRefusal(c.provider, next) ?? bindingChangeRefusal(c.provider, current as { kind?: string } | undefined, parsed);
            if (refusal) throw new Error(refusal);
            return next;
          }
          return options.parse({
            ...(current ? options.strip().parse(current) : {}),
            ...(raw ?? {}),
          });
        },
        ...(c.accountOnBinding
          ? {
              // A binding written before it recorded the company opens whichever connection
              // (tenant, vertical) finds, and throws once a second company is connected.
              stale: (binding, row) =>
                ((binding as { externalAccountRef?: string | null }).externalAccountRef ?? null) !== row.externalAccountRef,
            }
          : {}),
      };
      return [[c.provider, binder]];
    }),
  );
}

/**
 * The `{ provider → consent flow }` shape the connect-url relay takes (§3.5.3), derived
 * from the same array as everything else — so a connector that declares a round gets one
 * and a poll-only paste-credential connector cannot accidentally be offered one.
 */
export function connectFlowsFor(): Readonly<Record<string, ConnectFlowSpec | undefined>> {
  return Object.fromEntries(
    CONNECTORS.flatMap((c) => (c.consent ? [[c.provider, { startPath: c.consent.startPath }]] : [])),
  );
}

/** The `{ provider → checkout }` shape the checkout relay opens a payment through (#3189). */
export function paymentCheckoutsFor(env: ConnectorEnv): Readonly<Record<string, PaymentCheckout>> {
  return Object.fromEntries(CONNECTORS.flatMap((c) => (c.checkout ? [[c.provider, c.checkout(env)]] : [])));
}

/** The `{ provider → mail sender }` shape the email relay routes a tenant `from` through (#2098). */
export function mailSendersFor(env: ConnectorEnv): Readonly<Record<string, MailSender>> {
  return Object.fromEntries(CONNECTORS.flatMap((c) => (c.mail ? [[c.provider, c.mail(env)]] : [])));
}

/** The `{ provider → declared grants }` shape `createControlPlaneApi` takes (#726). */
export function connectorGrantsFor(): Readonly<Record<string, readonly string[]>> {
  return Object.fromEntries(CONNECTORS.map((c) => [c.provider, c.grants]));
}
