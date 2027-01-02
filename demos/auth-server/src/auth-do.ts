import { secretMatches } from '@substrat-run/contracts/wire-auth';
import { DurableObject } from 'cloudflare:workers';
import type { DBAdapter } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import { Hono } from 'hono';
import { compactVerify, createLocalJWKSet, type JSONWebKeySet } from 'jose';
import {
  PROBLEM_CONTENT_TYPE,
  problemForStatus,
  ISSUER_MAIL_BROKER_BINDING,
  type IssuerDeliveryModeState,
  SEND_EMAIL_KIND,
  PLATFORM_REQUEST_HEADER,
  TOKEN_EXCHANGE_GRANT_TYPE,
  resolveScopedEnvSpec,
  type ScopeDumpTable,
  type ScopeTable,
  type ScopeTablePage,
  type IssuerMailBrokerCallsBinding,
} from '@substrat-run/contracts';
import { introspectTables, introspectTable } from './introspect.js';
import { exportDump } from './dump.js';
import { claimIssuerNonce } from './wire-nonces.js';
import type { WireNonceMemo } from '@substrat-run/kernel';
import { schema } from './auth-schema.generated.js';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import { mergeAccounts, type MergeOutcome } from './account-merge.js';
import { recordErasures, wholeOrNotDone } from './erasure-mark.js';
import { ASK_AGAIN_MS, RewindDoor, type KeeperRpc } from './rewind-door.js';
import { KEEPER_OPS, keeperName, keeperOps, type KeeperOp } from './rewind-keeper.js';
import { RewindRefused, type PointInTime } from './rewind.js';
import { rewritePlaceholderAddresses, upgradeLegacySchema } from '../db/upgrade.js';
import { EndedHere, clientsOf, handOver, keepWaiting, noteClientOrigin, storeLogouts, waitAgain, type LogoutWriter } from './app-logouts.js';
import { buildAuth, signLogoutToken } from './auth.js';
import {
  personExchangeLimit,
  bindingsOf,
  carryAddress,
  memoryStore,
  rateLimitsOn,
  routedStore,
  uncountedForClient,
  type ExactStore,
  type RateLimitBinding,
} from './rate-limits.js';
import { fetchClientMetadataResource } from './cimd-fetch.js';
import { createAdminApi } from './admin-api.js';
import { ISSUER_THEME, clientBranding, issuerTheme } from './branding.js';
import { clientIdOrConsole, ensureConsoleClient } from './console-client.js';
import { clientSignIn, clientSignInRoute, clientStraightThrough, clientsLosingSignIn, readSignInPolicy } from './sign-in-policy.js';
import { readSignInLog, signInLoggerFor, type SignInLogQuery } from './sign-in-log.js';
import { PARTITION_PRUNE_KINDS, PRUNE_DEFAULTS, nextPruneAlarm, pruneExpired, pruneSettingsOf } from './expiry-prune.js';
import { optionalTwilioFrom } from './twilio.js';
import { ACCOUNT_LINKING, ALLOW_SIGNUP, MACHINE_SCOPES, accountLinkingMode, deliveredConfig, isTruthy, machineScopesOf, putDeliveredConfig, supabaseBridgeFrom } from './settings.js';
import { databaseConnectionSettings } from './database-connection.js';
import { genericProvidersFrom, publicProvidersFrom, readProviders, socialProvidersFrom, trustedProvidersFrom } from './providers.js';
import {
  bankIdApiUrl,
  fetchBankIdTransport,
  publicBankIdFrom,
  readBankIdConfig,
  type BankIdConfig,
  type BankIdTransport,
  type BankIdTransportKind,
} from './bankid.js';
import { hopBankIdTransport } from './bankid-transport-hop.js';
import type { EmailTransport } from '@substrat-run/adapter-email';
import { IntentEmailTransport } from './email-intent.js';
import { emailTransportFor, activeEmailProvider } from './email-provider.js';
import { pendingPlatformRequests, platformRequestHistory, settlePlatformRequest, settledBefore, clearsStoredMail, clearDueRecipients, MAIL_CLEAR_INTERVAL_MS, type IssuerSettle } from './platform-requests.js';
import {
  DELIVERY_HANDOFF_KEY,
  DELIVERY_MODE_KEY,
  armedHandoff,
  deliveryModeAfter,
  handOffJournal,
  handoffDue,
  journalMarks,
  type HandoffStorage,
  type IssuerBroker,
  type IssuerDeliveryMode,
  type IssuerHandoffState,
  type ToldDeliveryMode,
} from './broker-handoff.js';
import { brokerName, intentStateOf, MAIL_PERSON_DAYS, type IntentState } from '@substrat-run/kernel';
import { transportFor, senderFor, emailBrandOf, regionMailRefused, RefusingEmailTransport } from './email.js';
import { regionRefusal } from '@substrat-run/contracts';
import { ISSUER_LOCALE, issuerLocale } from './locale-wire.js';
import { AUTH_SERVER_ENV } from './manifest.js';
import { isResourcesEntry, parseResourcesEntry, syncPlatformResources } from './resources.js';
import { isOutsideClientsEntry, outsideApiGateOf, parseOutsideClientsEntry } from './outside-clients.js';
import {
  drainDrops,
  isPlacesEntry,
  parsePlacesEntry,
  pendingDrops,
  PLACE_DROP_RETRY_MS,
  queueDrop,
  settleDrop,
  syncPlaceRegistrations,
  type DropMembers,
} from './places.js';
import { isClientRedirectsEntry, parseClientRedirectsEntry, syncClientRedirects } from './client-redirects.js';
import { authenticateClient, servePlaces, serveReport } from './places-http.js';
import { isDelegationsEntry, parseDelegationsEntry, syncDelegations } from './delegations.js';
import {
  isSocialRelayEntry,
  parseSocialRelayEntry,
  relayHop,
  syncSocialRelay,
  type SocialRelayRefusal,
} from './social-relay.js';
import { claimHeal, recordHealResult, type HealClaim, type HealResult } from './social-relay-heal.js';
import { consentReach, exchangeToken } from './token-exchange.js';
import { backfillActivity } from './user-activity.js';
import { forgetThenRemove, localPeople, type People } from './people.js';
import { PersonLocks } from './person-locks.js';
import {
  auth0TokenForm,
  ensureManagementResource,
  managementApiApp,
  managementTokenVerifier,
  tokenAuthMethodOf,
} from './management-api.js';
import { ensureScimResource, scimApp, scimTokenVerifier } from './scim.js';
import {
  PreviewClientRefusal,
  claimsParent,
  mintPreviewClient,
  previewRetireTargets,
  retirePreviewClients,
  type RegisterClientFn,
} from './preview-clients.js';
import { ensureMachineClient, machineClientTarget, pauseMachineClient, removeMachineClient } from './app-machine-clients.js';
import {
  ensureManagedClient,
  ensureStudioClient,
  managedClientTarget,
  pauseManagedClient,
  removeManagedClient,
  removeStudioClient,
  studioClientTarget,
} from './managed-clients.js';
import { ISSUER_CLOSED } from './do-contract.js';
import type { ConfigEntry, InstanceMeta, IssuerRewindOutcome, IssuerState, PreviewClientOutcome, SessionSubject } from './do-contract.js';
import type {
  IssuerPoint,
  IssuerPointTake,
  IssuerRewindAddress,
  IssuerRewindEnd,
  IssuerRewindCheck,
  IssuerRewindEnded,
  IssuerRewindSettle,
  IssuerRewindSettled,
  IssuerRewindStart,
  IssuerRewindStarted,
  IssuerRewindState,
  EnsuredMachineClient,
  EnsuredManagedClient,
  MachineClientEnsure,
  MachineClientPause,
  MachineClientRemove,
  ManagedClientEnsure,
  ManagedClientPause,
  ManagedClientRemove,
  MintedPreviewClient,
  PreviewClientCheck,
  PreviewClientClaim,
  PreviewClientMint,
  PreviewClientRetire,
  RemovedMachineClient,
  PausedMachineClient,
  PausedManagedClient,
  RemovedManagedClient,
  RemovedStudioClient,
  StudioClientEnsure,
  StudioClientRemove,
  RetiredPreviewClients,
} from '@substrat-run/contracts';
import { log, noteVersion } from './log.js';
import { PAGE_PATH_HEADER, pageTemplateFor } from './page-template-data.js';
import { indexHtml } from './assets.js';
import { findClaim, nextClaimExpiry, pruneExpiredClaims, putClaim, releaseClaim, type ClaimAnswer, type ClaimedBucket, type ClaimOwner } from './partition-claims.js';
import { durablePartitions, durablePeople, partitionName, type PartitionNamespace, type PartitionRpc } from './partition-rpc.js';
import { partitionedAdapter } from './partitioned-adapter.js';
import { PARTITIONS_ENTRY, partitionCount, PartitionSwitchRefused, switchOnPartitions } from './partition-switch.js';
import { runPersonOp, type PersonOpName } from './person-ops.js';
import type { Claim, QueryMethod } from './partition-route.js';
import { PARTITION_STATEMENTS } from './partition-schema.js';
import { LimitWatch, raiseFlag, type Reading } from './limit-watch.js';

/**
 * One issuer, as one Durable Object. STANDALONE (own worker, own hostname): a single
 * instance under a fixed name — the original shape. HOSTED (dispatch namespace, behind
 * the router): one instance PER SCOPE, addressed by the routed scope id, so every
 * installed Auth Server app is its own issuer. Either way the DO owns the ENTIRE
 * identity store — users, sessions, OAuth clients, access tokens, consent, and the JWKS
 * signing keys — in its own SQLite. Its Better Auth signing secret is generated here on
 * first init and persisted in its own `config` table, so there is no shared
 * `wrangler secret` to set, and no two issuers can ever share one.
 *
 * The worker never runs Better Auth; it forwards the `/api/auth/*` surface here. `fetch`
 * runs Better Auth's handler for everything except the small `/__*` control probes.
 */

export interface AuthServerDoEnv {
  /** The id of the version being served, injected by the platform (`src/log.ts`). */
  SUBSTRAT_VERSION_ID?: string;
  /** The Cloudflare Email Service `send_email` binding (password-reset / verification mail).
   *  Present only in a STANDALONE deploy; a hosted dispatch instance has no such binding and
   *  writes its mail as an intent the platform drains instead (`email-intent.ts`). */
  EMAIL?: import('@substrat-run/adapter-email').SendEmailBinding;
  /** The sender address; its domain must be onboarded for sending. */
  EMAIL_FROM?: string;
  /** Optional issuer pin. Unset (the default), the issuer derives from each request's own
   *  origin — every hostname the router binds to this scope answers as itself, and discovery
   *  can never advertise an origin that doesn't route here. Set only when the request origin
   *  can't be trusted (standalone behind a rewriting proxy). */
  PUBLIC_ORIGIN?: string;
  /** Bootstrap admin address — when set with ADMIN_PASSWORD, seeded as `admin` on first init. */
  ADMIN_EMAIL?: string;
  /** Standalone administrator secret. */
  ADMIN_PASSWORD?: string;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_VERIFY_SERVICE_SID?: string;
  /** Injected into every dispatch script by the WfP uploader (#303, hosted mode). The issuer
   *  object presents neither to anybody (#3374): its mail is an intent, and platform sign-in's
   *  self-heal is asked from the worker. `CONTROL_PLANE_URL` only says the feature exists here. */
  ROUTER_SECRET?: string;
  PLATFORM_SECRET?: string;
  /** What the region this runs in does not offer (#4648); absent on Cloudflare. */
  SUBSTRAT_REGION_UNAVAILABLE?: string;
  CONTROL_PLANE_URL?: string;
  /** A Cloudflare mTLS-certificate binding (`mtls_certificates` in wrangler.jsonc) holding the
   *  BankID RP client certificate — the worker's only way to present one, since workerd's
   *  `fetch` takes no per-request client cert. STANDALONE deploys only; absent (every hosted
   *  dispatch instance), BankID goes through the platform relay's hop instead
   *  (`bankid-transport-hop.ts`), or stays configured-but-unoffered if this install has no
   *  relay client. */
  BANKID?: { fetch(input: string, init?: RequestInit): Promise<Response> };
  /** K-74 (#3695): the app's delivery broker, which the uploader supplies to a hosted issuer whose
   *  bundle registers one (`worker.ts`). Absent standalone, and the journal hands off nothing. */
  SUBSTRAT_DELIVERY_BROKER?: { idFromName(name: string): unknown; get(id: unknown): unknown };
  /** K-71: a shared issuer's partitions (`AuthPartitionDO`), addressed only by an issuer whose
   *  partition switch is on (`src/partition-switch.ts`). Absent on an entry that binds none. */
  AUTH_PARTITION?: PartitionNamespace;
  [ISSUER_MAIL_BROKER_BINDING]?: IssuerMailBrokerCallsBinding;
  /** The app's name in its broker's (`brokerName`), as a kernel scope reads it. */
  SUBSTRAT_VERTICAL?: string;
  /** K-83 Q9: `on` puts Better Auth's limits behind `rate-limits.ts`. Unset, nothing changes. */
  AUTH_RATE_LIMITS?: string;
  /** `on` clears the mail settled before every settle marked it. Anything else only counts it (`settledBefore`). */
  CLEAR_STORED_MAIL?: string;
  /** Cloudflare's rate limiting binding for plain traffic (`ratelimits` in wrangler.jsonc). Asked
   *  only with the switch on; absent (a pushed issuer, local), the exact store answers. */
  AUTH_RATE_LIMIT_TRAFFIC?: RateLimitBinding;
}

export class AuthServerDO extends DurableObject<AuthServerDoEnv> {
  /** This issuer's Better Auth signing secret — generated in this DO, never a worker binding. */
  private authSecret!: string;
  /** The exact count for this issuer's credential limits (`rate-limits.ts`), kept for the object's life. */
  readonly #exactLimits: ExactStore = memoryStore();
  constructor(ctx: DurableObjectState, env: AuthServerDoEnv) {
    super(ctx, env);
    // Before anything below can log: the DO may run in an isolate the worker's middleware
    // never reached, so it records the version from its own env (`src/log.ts`).
    noteVersion(env);
    ctx.blockConcurrencyWhile(async () => {
      const started = await this.rewind.starting();
      // BEFORE the DDL: `CREATE TABLE IF NOT EXISTS` cannot fix a table whose shape changed,
      // and `oauthProvider` reuses two of the old plugin's table names with new columns.
      const upgrade = upgradeLegacySchema(ctx.storage.sql);
      if (upgrade.renamed.length || upgrade.added.length || upgrade.dropped.length) {
        log.info('schema upgraded', { upgrade });
      }
      for (const stmt of SCHEMA_STATEMENTS) ctx.storage.sql.exec(stmt);
      started();
      try {
        recordErasures(ctx.storage.sql);
      } catch (error) {
        // People sign in without it. Nothing is claimed to be recorded until a start sets it up.
        log.error('erasures are not recorded', { error });
      }
      // Once per install, after the DDL that creates its tables (`user-activity.ts`).
      if (backfillActivity(ctx.storage.sql)) log.info('backfilled sign-in activity');
      const rewritten = rewritePlaceholderAddresses(ctx.storage.sql, Date.now());
      if (rewritten) log.info('rewrote BankID placeholder addresses', { rewritten });
      // The issuer's own console, as a row in its own registry (`console-client.ts`).
      // Seeded here rather than at provisioning time because a STANDALONE deploy is never
      // provisioned, and both shapes need it — waking the DO is the one thing every install
      // does. Idempotent, and it never overwrites what an operator has put on the row.
      if (ensureConsoleClient(ctx.storage.sql)) log.info('seeded the admin console client');
      const row = [...ctx.storage.sql.exec("SELECT value FROM config WHERE key = 'auth_secret'")][0] as
        | { value: string }
        | undefined;
      if (row) {
        this.authSecret = row.value;
      } else {
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        this.authSecret = btoa(String.fromCharCode(...bytes));
        ctx.storage.sql.exec("INSERT INTO config (key, value) VALUES ('auth_secret', ?)", this.authSecret);
      }
      // Earlier versions stored delivered bootstrap credentials alongside ordinary settings.
      ctx.storage.sql.exec("DELETE FROM config WHERE key = 'cfg:ADMIN_PASSWORD'");
      // Only a standalone operator's own bindings can seed on wake. Hosted setup requires
      // a fresh installer delivery, including on upgrade from older stored settings.
      if (!this.env.ROUTER_SECRET && !this.env.PLATFORM_SECRET && !this.env.CONTROL_PLANE_URL && !this.instanceMeta()) {
        try {
          await this.seedAdmin(this.env.ADMIN_EMAIL, this.env.ADMIN_PASSWORD);
        } catch {
          log.error('Standalone administrator setup failed. Check the email and 8–128 character password.');
        }
      }
    });
  }

  private async seedAdmin(address?: string, password?: string, pending?: Record<string, string>): Promise<void> {
    const email = address?.trim();
    if (!email || !password || !this.needsSetup()) return;
    if (password.length < 8 || password.length > 128) {
      throw new Error('Admin password must be at least 8 and at most 128 characters.');
    }
    try {
      const auth = this.auth(pending?.PUBLIC_ORIGIN ?? this.effectiveCfg().PUBLIC_ORIGIN ?? 'http://localhost', {
        allowSignup: true,
        ...(pending ? { pending } : {}),
      });
      const created = await auth.api.signUpEmail({ body: { email, password, name: 'Administrator' } });
      if (this.partitions()) {
        // The person is in their partition, so their seat is set there, and the marker after it.
        if (!(await this.people().ofUser(created.user.id, 'makeAdministrator', created.user.id))) {
          throw new Error('Choose an unused administrator address.');
        }
        this.ctx.storage.sql.exec("INSERT OR IGNORE INTO config (key, value) VALUES ('admin_initialized', '1')");
        return;
      }
      this.ctx.storage.transactionSync(() => {
        const sql = this.ctx.storage.sql;
        const updated = sql.exec("UPDATE user SET role = 'admin', email_verified = 1 WHERE id = ? RETURNING id", created.user.id);
        if (![...updated].length) throw new Error('Choose an unused administrator address.');
        sql.exec("INSERT OR IGNORE INTO config (key, value) VALUES ('admin_initialized', '1')");
      });
    } catch {
      throw new Error('Could not create the administrator. Check the email and password and save again.');
    }
  }

  /** A Better Auth instance over THIS DO's SQLite, issuing for `origin`. The issuer is the
   *  request's own origin unless PUBLIC_ORIGIN pins it — per-hostname derivation keeps
   *  discovery self-consistent on every hostname bound to this scope (OIDC requires the
   *  advertised `issuer` to match the URL discovery was fetched from). */
  private auth(origin: string, overrides?: { allowSignup?: boolean; pending?: Record<string, string> }, transport: EmailTransport = this.transport(), ended?: EndedHere) {
    const cfg = this.effectiveCfg(overrides?.pending);
    const providers = readProviders(this.ctx.storage.sql);
    const baseURL = cfg.PUBLIC_ORIGIN ?? origin;
    const db = drizzle(this.ctx.storage, { schema });
    return buildAuth({
      // The worker routes the grant here (`routes.ts` → `/__token-exchange`), so discovery says so.
      servesTokenExchange: true,
      ...(rateLimitsOn(this.env.AUTH_RATE_LIMITS)
        ? {
            rateLimits: {
              store: routedStore({ exact: this.#exactLimits, bindings: bindingsOf(this.env), issuer: this.ctx.id.toString() }),
              exact: this.#exactLimits,
              // The address Cloudflare's edge sets and a caller cannot choose, as BankID reads it.
              clientIpHeader: 'cf-connecting-ip',
            },
          }
        : {}),
      database: this.database(drizzleAdapter(db, { provider: 'sqlite', schema })),
      secret: this.authSecret,
      baseURL,
      // Both the canonical origin and the actual request origin are trusted, so local
      // `wrangler dev` (no PUBLIC_ORIGIN) and a real deploy both work.
      trustedOrigins: [...new Set([baseURL, origin])],
      // EMAIL is a Cloudflare binding (infra, not a declared string key), so it's read from
      // env directly; the sender address is the manifest-declared EMAIL_FROM.
      transport,
      sender: senderFor(cfg.EMAIL_FROM, cfg.EMAIL_FROM_NAME),
      defaultLocale: issuerLocale(cfg[ISSUER_LOCALE]),
      emailBrand: emailBrandOf(issuerTheme(cfg[ISSUER_THEME])),
      // workerd has no DNS API, so this honours three of the transport contract's four
      // clauses and says which one it cannot. `cimd-fetch.ts` carries the reasoning.
      fetchClientMetadataResource,
      // Re-read per request (this whole method is), so the dashboard's sign-up toggle takes
      // effect on the next request rather than the next deploy.
      allowSignup: overrides?.allowSignup ?? isTruthy(cfg[ALLOW_SIGNUP]),
      // The Username-Password connection's own setting (#3344), read per request like the rest;
      // the deprecated `REQUIRE_EMAIL_VERIFICATION` key only until the connection has a value.
      requireEmailVerification: databaseConnectionSettings(this.ctx.storage.sql, cfg).requireEmailVerification,
      // Refused only where there is no transport at all: an issuer with its own provider enabled still sends.
      ...(regionMailRefused(this.env) && !activeEmailProvider(this.ctx.storage.sql) ? { refuseMail: () => { throw regionRefusal('mail'); } } : {}),
      // The machine-client ceiling, on the same per-request read: narrowing it takes the dropped
      // scopes out of the next token minted. A refused value reads as none (`machineScopesOf`).
      machineScopes: machineScopesOf(cfg[MACHINE_SCOPES]).scopes,
      // Federated sign-in, read from the registry on the same per-request basis — a provider
      // enabled in the dashboard answers the next request.
      socialProviders: socialProvidersFrom(providers),
      genericProviders: genericProvidersFrom(providers),
      trustedProviders: trustedProvidersFrom(providers),
      // Read on the same per-request basis, so switching the mode in the dashboard decides the
      // very next federated sign-in rather than the next deploy.
      autoLinkAccounts: accountLinkingMode(cfg[ACCOUNT_LINKING]) === 'link',
      // The legacy-secret bridge, when configured. It is handed the SAME linking answer:
      // a plugin mints accounts through the internal adapter and so never passes through
      // Better Auth's own implicit-linking rules, which would leave a second door
      // quietly ignoring the operator's policy.
      supabase: supabaseBridgeFrom(cfg, accountLinkingMode(cfg[ACCOUNT_LINKING]) === 'link'),
      bankid: this.bankid(readBankIdConfig(this.ctx.storage.sql), ended),
      phoneVerifier: optionalTwilioFrom(cfg),
      // Read per request like everything else here, so narrowing a client in the dashboard
      // decides the very next authorize request rather than the next deploy.
      signInPolicyFor: (clientId) => readSignInPolicy(this.ctx.storage.sql, clientId),
      // Read per decision too, so taking an outside app off the list refuses its next refresh.
      outsideApi: outsideApiGateOf(this.ctx.storage.sql),
      straightThroughFor: (clientId) => clientStraightThrough(this.ctx.storage.sql, clientId, () => this.offeredProviders()),
      // The sign-in log writes into THIS issuer's own SQLite, which is what makes it readable
      // where a hosted install can actually be read: the admin console, the dashboard's Data
      // tab, and `/internal/export`. A dispatch-namespace script's `console.log` is none of
      // those.
      recordSignIn: signInLoggerFor(this.ctx.storage.sql, this.people()),
      // When each application last got a token for a person — the Management API's extension
      // read (#3107, `management-api.ts`).
      recordToken: async (userId, clientId) => {
        await this.people().ofUser(userId, 'recordClientToken', userId, clientId);
        // Pinned, every app sees the one origin, and there is nothing to remember.
        if (ended && !cfg.PUBLIC_ORIGIN) noteClientOrigin(this.ctx.storage.sql, clientId, baseURL);
      },
      ...(ended ? { ended } : {}),
      fetchSignInDiagnostic: (input, init) => globalThis.fetch(input, init),
      // `ctx.waitUntil`, which is the DO's own way of saying "finish this, but not before the
      // response". Better Auth cannot find it by itself — it is handed a `Request` and nothing
      // else — so without this line a new user's verification email is awaited inside the
      // callback and the browser's redirect waits on the platform mail relay.
      runInBackground: (promise) => {
        this.ctx.waitUntil(promise.catch((e: unknown) => log.error('background task failed', { error: e })));
      },
    });
  }

  /** BankID for `buildAuth` — only when configured, enabled, AND this worker can present the
   *  client certificate (`bankidTransport`), through the hop only once a connection test has
   *  passed (`publicBankIdFrom`). The binding's certificate is fixed at deploy time;
   *  the panel's environment choice still decides which API it is presented to. */
  private bankid(cfg: BankIdConfig | undefined, ended?: EndedHere) {
    if (!cfg || cfg.disabled) return undefined;
    const transport = this.bankidTransport(cfg);
    // The login screen's own rule, so a flow it does not offer cannot be started directly either.
    if (!transport || !publicBankIdFrom(cfg, transport.kind)) return undefined;
    return {
      apiUrl: bankIdApiUrl(cfg.environment),
      transport: transport.transport,
      allowSignup: cfg.allowSignup,
      // Set by Cloudflare's edge on every request and not forgeable through it — the one
      // address this worker can honestly report to BankID as the end user's.
      clientIpHeader: 'cf-connecting-ip',
      // The merge is the one half of this that is not the issuer's own config, and it runs
      // here because a DO's writes commit one by one outside `transactionSync`.
      ...(cfg.requireEmail ?? true ? {
        requireEmail: {
          // Joining two accounts is not built across partitions: refused there, as an app in use is.
          merge: (placeholderId: string, otherId: string) => {
            if (this.partitions()) return { refused: 'Ask an administrator to join these accounts.' };
            const { sql } = this.ctx.storage;
            // Either may be the one that retires, and its rows go with it.
            const clients = new Map([placeholderId, otherId].map((id) => [id, clientsOf(sql, id)]));
            let outcome: MergeOutcome;
            try {
              outcome = wholeOrNotDone('merge by the person', () => this.ctx.storage.transactionSync(() => mergeAccounts(sql, placeholderId, otherId, Date.now())));
            } catch {
              // The BankID order is spent by now, so trying again starts there.
              return { refused: 'Your accounts could not be joined, and nothing was changed. Start again with BankID.' };
            }
            if ('survivor' in outcome) {
              const retired = outcome.survivor === placeholderId ? otherId : placeholderId;
              void ended?.personEnded(retired, clients.get(retired));
            }
            return outcome;
          },
        },
      } : {}),
    };
  }

  /**
   * How this instance presents BankID's certificate: the mTLS binding of a standalone deploy,
   * else the platform relay's hop for a hosted install the platform has registered there, else
   * not at all. One answer, read by the sign-in plugin, the login screen and the console's
   * connection test alike.
   */
  /**
   * Where this issuer's people are (K-71): its own SQLite, or, once its partition switch is on
   * (`src/partition-switch.ts`), its partition objects. The switch is off for every issuer until
   * the platform turns it on for a new one.
   */
  private people(): People {
    const on = this.partitions();
    if (on) return durablePeople(on.ns, this.ctx.id.toString(), on.count);
    return localPeople(this.ctx.storage.sql, (fn) => this.ctx.storage.transactionSync(fn), this.#personLocks);
  }

  /**
   * Where this issuer's people are, when its partition switch is on (K-71, `src/partition-switch.ts`):
   * the namespace and the count. Its partitions are named by this object's own id, so no two issuers
   * share one. A switch on with no binding to reach them is an error, never a quiet fall back to
   * this object's SQLite, where none of its people are.
   */
  private partitions(): { ns: PartitionNamespace; count: number } | undefined {
    const count = partitionCount(this.ctx.storage.sql);
    if (count === undefined) return undefined;
    if (!this.env.AUTH_PARTITION) throw new Error('this issuer\u2019s people are in partitions, and this entry binds none');
    return { ns: this.env.AUTH_PARTITION, count };
  }

  /** Better Auth's database: this object's own, or, with the switch on, its partitions in front of it. */
  private database(own: ReturnType<typeof drizzleAdapter>): ReturnType<typeof drizzleAdapter> {
    const on = this.partitions();
    return on ? partitionedAdapter(durablePartitions(on.ns, this.ctx.id.toString(), on.count, own)) : own;
  }

  /** Its people's locks, while they are in this object (`src/person-locks.ts`). */
  readonly #personLocks = new PersonLocks();

  /** The watch on this object's storage and traffic (K-71, `src/limit-watch.ts`). */
  readonly #limitWatch = new LimitWatch();

  /**
   * Count this request, and read the storage when it is due: at half of either limit, a flag in
   * `config` and a warning in the log. It switches nothing. Never in the way of the request.
   */
  private watchLimits(now: number): void {
    try {
      const traffic = this.#limitWatch.request(now);
      if (traffic) this.flagLimit(traffic, now);
      if (this.#limitWatch.storageDue(now)) {
        const storage = this.#limitWatch.storage(this.ctx.storage.sql.databaseSize);
        if (storage) this.flagLimit(storage, now);
      }
    } catch (error) {
      log.error('limit watch failed', { error });
    }
  }

  private flagLimit(reading: Reading, now: number): void {
    if (!raiseFlag(this.ctx.storage.sql, reading, now)) return;
    log.warn('issuer at half of a limit', { limit: reading.kind, value: reading.value, of: reading.limit, share: Number((reading.value / reading.limit).toFixed(2)) });
  }

  /**
   * How a write removing an app drops its entries (`places.ts`): in the same transaction when the
   * people are in this object; otherwise queued in that transaction, for `drainPlaceDrops` once it
   * has committed.
   */
  private placeDrops(): DropMembers | undefined {
    return this.people().inOneObject ? undefined : queueDrop(this.ctx.storage.sql, Date.now());
  }

  /**
   * Drop the queued apps' entries in every partition: after each write that may have queued one,
   * which finishes an earlier write's drop that failed too, and from the alarm. A drop that fails
   * stays queued and arms the alarm to retry it; the write still answers with the failure.
   */
  private async drainPlaceDrops(): Promise<void> {
    if (pendingDrops(this.ctx.storage.sql) === 0) return;
    try {
      await this.oneDrainAtATime(() => drainDrops(this.ctx.storage.sql, this.people()));
    } catch (error) {
      await this.armAlarmBy(Date.now() + PLACE_DROP_RETRY_MS);
      throw error;
    }
  }

  /**
   * Finish one app's queued drop before a report writes under it (`settleDrop`). In line behind
   * any drain under way, so a drop already sent to a partition cannot arrive after the report's
   * write there.
   */
  private async settlePlaceDrop(appScopeId: string): Promise<void> {
    try {
      await this.oneDrainAtATime(() => settleDrop(this.ctx.storage.sql, this.people(), appScopeId));
    } catch (error) {
      await this.armAlarmBy(Date.now() + PLACE_DROP_RETRY_MS);
      throw error;
    }
  }

  #drains: Promise<unknown> = Promise.resolve();

  /** Run `fn` after every drain this object started before it has settled. */
  private oneDrainAtATime<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#drains.then(fn, fn);
    this.#drains = run.catch(() => undefined);
    return run;
  }

  private bankidTransportKind(): BankIdTransportKind {
    if (this.env.BANKID) return 'direct';
    return relayHop(this.ctx.storage.sql) ? 'hop' : 'none';
  }

  private bankidTransport(cfg: BankIdConfig): { kind: BankIdTransportKind; transport: BankIdTransport } | undefined {
    const binding = this.env.BANKID;
    if (binding) return { kind: 'direct', transport: fetchBankIdTransport((url, init) => binding.fetch(url, init)) };
    const hop = relayHop(this.ctx.storage.sql);
    if (hop) return { kind: 'hop', transport: hopBankIdTransport(hop, cfg, (input, init) => globalThis.fetch(input, init)) };
    return undefined;
  }

  /**
   * The instance's `InstanceMeta` (its tenant + scope), recorded by `provisionInstance` in
   * hosted mode. Absent in a standalone deploy (nothing provisions it), which is exactly the
   * signal used to choose the transport below.
   */
  private instanceMeta(): InstanceMeta | undefined {
    const row = [...this.ctx.storage.sql.exec("SELECT value FROM config WHERE key = 'instance'")][0] as
      | { value: string }
      | undefined;
    return row ? (JSON.parse(row.value) as InstanceMeta) : undefined;
  }

  /**
   * Choose how this issuer sends mail (#303, #3374). An enabled email provider of its own
   * (`email-provider.ts`) wins over both of the following. Otherwise HOSTED — an instance the platform
   * provisioned, so it has a recorded `(tenant, scope)` — writes each mail as a `send-email`
   * intent in its own journal (`email-intent.ts`), and the platform's drain sends it, gated by
   * the `emailSender` grant as the relay was. It holds no `send_email` binding (the §4 sandbox
   * refuses one) and presents no credential to anybody. STANDALONE — its own worker with an
   * `EMAIL` binding — sends directly. Neither ⇒ the drop-mock, so a reset never crashes; the link
   * is still observable in `wrangler tail` / the dev terminal.
   *
   * A new transport per call: `fetch` asks the one its request used whether it wrote.
   */
  private transport(): EmailTransport {
    // The issuer's own provider first (`email-provider.ts`): an administrator who set up their
    // organisation's Microsoft 365 here chose where this issuer's mail comes from, hosted or not.
    return emailTransportFor(this.ctx.storage.sql, () =>
      // A region with no mail decides first: its configured instance would otherwise queue an intent nobody drains.
      regionMailRefused(this.env) ? new RefusingEmailTransport() : this.instanceMeta() ? new IntentEmailTransport({ sql: this.ctx.storage.sql }) : transportFor(this.env),
    );
  }

  /**
   * Platform sign-in's self-heal (#1544): the instance this issuer can ask the platform for,
   * which needs the control plane's URL and a provisioned instance. The worker makes the call
   * and the platform knows the caller from the dispatch (#3374 (d)(2)), so no credential is
   * needed. Undefined standalone, where the feature is absent.
   */
  private socialRelayInstance(): InstanceMeta | undefined {
    return this.env.CONTROL_PLANE_URL ? this.instanceMeta() : undefined;
  }

  /**
   * The platform's drain over this issuer's intent journal (#3374, `platform-requests.ts`), for
   * the worker's `/internal/platform-requests` routes. Each holds the call to the instance the
   * platform provisioned here: a `(tenant, scope)` that is not this issuer's is `null`, which the
   * route answers as not found. An instance never provisioned has written nothing: an empty list.
   */
  private ownsScope(tenantId: string, scopeId: string): boolean | null {
    const meta = this.instanceMeta();
    if (!meta) return null;
    return meta.tenantId === tenantId && meta.scopeId === scopeId;
  }

  async listPlatformRequests(
    tenantId: string,
    scopeId: string,
    /** #3695: the delivery mode the drain told on this read; absent from a control plane from before. */
    broker?: { mode: ToldDeliveryMode; environment?: string; issuerMail?: true },
  ): Promise<unknown[] | { rows: unknown[]; liveAfter: string } | null> {
    const owns = this.ownsScope(tenantId, scopeId);
    if (owns === false) return null;
    if (owns === null) return [];
    // Never in the way of the drain's read: a mode that cannot be stored is told again next pass.
    const liveAfter = broker
      ? await this.learnDeliveryMode(broker).catch((error: unknown) => {
          log.error('delivery mode: not stored', { error });
          return undefined;
        })
      : undefined;
    // Logouts go into the journal as the drain empties it, so this read is what hands them over.
    await handOver(this.logoutWriter(tenantId));
    const rows = pendingPlatformRequests(this.ctx.storage.sql);
    return liveAfter === undefined ? rows : { rows, liveAfter };
  }

  /**
   * #3695: the delivery mode the platform told this issuer, kept in storage KV. Going live fences at
   * the journal's newest row; while live, a handoff runs now, so anything a lost handoff left
   * reaches the broker without waiting for the next mail.
   */
  private async learnDeliveryMode(broker: { mode: ToldDeliveryMode; environment?: string; issuerMail?: true }): Promise<string | undefined> {
    const storage = this.handoffStorage();
    const prior = await storage.getMode();
    const capable = broker.issuerMail === true && !!this.env[ISSUER_MAIL_BROKER_BINDING] && !!this.env.SUBSTRAT_DELIVERY_BROKER;
    const next = deliveryModeAfter(prior, broker.mode, broker.environment, () => journalMarks(this.ctx.storage.sql), capable);
    if (next !== prior) await storage.putMode(next);
    if (next) await this.armHandoff();
    return next?.liveAfter;
  }

  /**
   * K-74 (#3695): the delivery mode this issuer holds, read without telling it anything, for the
   * platform's retirement readiness. Mail is acknowledged live only while the stored mode carries the
   * live fence and both bindings it needs are still bound, as `learnDeliveryMode` judges them; a
   * re-upload that dropped one is not live, whatever the last told mode left stored. `null` for a
   * `(tenant, scope)` that is not this issuer's instance.
   */
  async deliveryModeState(tenantId: string, scopeId: string): Promise<IssuerDeliveryModeState | null> {
    const owns = this.ownsScope(tenantId, scopeId);
    if (owns === false) return null;
    const mode = owns === null ? null : await this.handoffStorage().getMode();
    const bound = !!this.env[ISSUER_MAIL_BROKER_BINDING] && !!this.env.SUBSTRAT_DELIVERY_BROKER;
    return {
      on: mode !== null,
      ...(mode?.environment ? { environment: mode.environment } : {}),
      issuerMailLive: mode?.liveAfter !== undefined && bound,
    };
  }

  /** Read just the state of this scope's mail, never the address, message or sign-in material. */
  async intentDeliveryState(tenantId: string, scopeId: string, id: string): Promise<IntentState> {
    if (this.ownsScope(tenantId, scopeId) !== true) return 'absent';
    const rows = this.ctx.storage.sql.exec('SELECT status FROM platform_request WHERE id = ? AND kind = ?', id, SEND_EMAIL_KIND).toArray();
    return intentStateOf(rows);
  }

  /** #3695: the mode and the handoff's state, in this object's storage KV; the retry armed on its alarm. */
  private handoffStorage(): HandoffStorage {
    const kv = this.ctx.storage;
    return {
      getMode: async () => (await kv.get<IssuerDeliveryMode>(DELIVERY_MODE_KEY)) ?? null,
      putMode: async (mode) => {
        if (mode) await kv.put(DELIVERY_MODE_KEY, mode);
        else await kv.delete(DELIVERY_MODE_KEY);
      },
      getState: async () => (await kv.get<IssuerHandoffState>(DELIVERY_HANDOFF_KEY)) ?? null,
      putState: async (state) => kv.put(DELIVERY_HANDOFF_KEY, state),
      armBy: (at) => this.armAlarmBy(at),
    };
  }

  /** #3695: the app's broker for this issuer's tenant (and environment), or null when none is bound. */
  private deliveryBroker(tenantId: string, environment?: string): IssuerBroker | null {
    const ns = this.env.SUBSTRAT_DELIVERY_BROKER;
    if (!ns) return null;
    return ns.get(ns.idFromName(brokerName(tenantId, this.env.SUBSTRAT_VERTICAL ?? 'vertical', environment))) as IssuerBroker;
  }

  /** One handoff at a time on this object: a second ask waits for the first and runs after it. */
  private handoffChain: Promise<unknown> = Promise.resolve();

  private handOffNow(): Promise<unknown> {
    const run = async () => {
      const meta = this.instanceMeta();
      if (!meta) return;
      const mode = await this.handoffStorage().getMode();
      await handOffJournal(
        this.ctx.storage.sql,
        { tenantId: meta.tenantId, scopeId: meta.scopeId },
        this.deliveryBroker(meta.tenantId, mode?.environment),
        this.handoffStorage(),
        Date.now,
      );
    };
    this.handoffChain = this.handoffChain.then(run, run);
    return this.handoffChain;
  }

  /**
   * #3695: while the mode is live, store a retry before anything else, so a handoff lost with the
   * object still runs from the alarm, and start one now in the background, unless a failed one's
   * back-off is still running (`armedHandoff`). Never fails its caller.
   */
  private async armHandoff(): Promise<void> {
    const storage = this.handoffStorage();
    const mode = await storage.getMode();
    if (mode?.liveAfter === undefined) return;
    const state = await storage.getState();
    const { due, runNow } = armedHandoff(state, Date.now());
    if (state?.due !== due) await storage.putState({ ...state, due });
    await this.armAlarmBy(due);
    if (!runNow) return;
    this.ctx.waitUntil(
      this.handOffNow()
        .then(() => this.rearmAlarm())
        .catch((error: unknown) => log.error('delivery handoff failed', { error })),
    );
  }

  async listPlatformRequestHistory(
    tenantId: string,
    scopeId: string,
    filter: { kind?: string; status?: 'pending' | 'done' | 'failed'; limit?: number },
  ): Promise<unknown[] | null> {
    const owns = this.ownsScope(tenantId, scopeId);
    if (owns === false) return null;
    return owns === null ? [] : platformRequestHistory(this.ctx.storage.sql, filter);
  }

  /** `null` when the scope is not this issuer's; else whether a row moved (a repeat moves none). */
  async settlePlatformRequest(tenantId: string, scopeId: string, id: string, outcome: IssuerSettle): Promise<boolean | null> {
    if (this.ownsScope(tenantId, scopeId) !== true) return null;
    const now = new Date();
    const moved = this.ctx.storage.transactionSync(() => {
      if (outcome.status === 'failed') waitAgain(this.ctx.storage.sql, tenantId, id, now);
      return settlePlatformRequest(this.ctx.storage.sql, id, outcome, now);
    });
    this.lookAtStoredMail(scopeId, now);
    if (moved && outcome.status !== 'pending') await this.afterMailSettled(now.getTime());
    return moved;
  }

  /** When this instance last looked for mail whose address is due (`clearDueRecipients`). */
  private mailClearedAt = 0;
  /** The time the alarm is known to fire by, as this instance armed it for a settled mail's address. */
  private mailArmedBy: number | undefined;

  /**
   * After a settle: the addresses that are due, at most once an hour, since each look reads the whole table. Then
   * the object's own alarm is made to fire by the day this mail's address is due, so an issuer that settles nothing
   * more still clears it (`prunePass`). An earlier alarm is kept. Never costs the settle its answer.
   */
  private async afterMailSettled(now: number): Promise<void> {
    try {
      if (now - this.mailClearedAt >= MAIL_CLEAR_INTERVAL_MS) {
        this.mailClearedAt = now;
        this.ctx.storage.transactionSync(() => clearDueRecipients(this.ctx.storage.sql, new Date(now)));
      }
      const by = now + MAIL_PERSON_DAYS * 24 * 60 * 60_000;
      if (this.mailArmedBy !== undefined && this.mailArmedBy <= by) return;
      await this.armAlarmBy(by);
      this.mailArmedBy = by;
    } catch (err) {
      console.error('auth-server: could not clear the addresses of settled mail; its alarm tries again', err);
    }
  }

  /** Counted once a wake; cleared a batch at each settle until none is left. After the settle, which its failure never costs. */
  private lookAtStoredMail(scopeId: string, now: Date): void {
    if (!this.storedMail) return;
    const clear = clearsStoredMail(this.env.CLEAR_STORED_MAIL);
    try {
      this.storedMail = this.ctx.storage.transactionSync(() => settledBefore(this.ctx.storage.sql, now, scopeId, clear)) > 0 && clear;
    } catch (err) {
      console.error('auth-server: could not look at its settled mail; the next settle tries again', err);
    }
  }

  /** Whether the next settle looks at mail settled before a settle marked it. */
  private storedMail = true;

  async claimSocialRelayHeal(): Promise<HealClaim | null> {
    return claimHeal(this.ctx.storage.sql, this.socialRelayInstance(), 'auto', new Date());
  }

  async recordSocialRelayHeal(attempt: string, result: HealResult): Promise<void> {
    recordHealResult(this.ctx.storage.sql, attempt, result);
  }

  /**
   * Record what this instance IS — called by the platform-gated `/internal/provision`
   * (K-31, hosted mode). Waking the DO is what materializes the issuer (the constructor
   * creates the schema and mints the signing secret), so this only has to persist the
   * metadata — and any config delivered WITH provisioning, so an instance can arrive
   * with its bootstrap admin in the same call. INSERT OR REPLACE keeps it idempotent —
   * the control plane's reconciliation sweep re-runs provisioning, and a retry must
   * converge, not duplicate.
   */
  async provisionInstance(meta: InstanceMeta, config?: ConfigEntry[], installer?: string): Promise<void> {
    if (installer && !this.instanceMeta()) {
      this.ctx.storage.sql.exec("INSERT OR IGNORE INTO config (key, value) VALUES ('installer', ?)", installer);
    }
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO config (key, value) VALUES ('instance', ?)",
      JSON.stringify(meta),
    );
    if (config?.length) {
      // A repeated provision acknowledges the install without repeating setup.
      await this.setInstanceConfig(this.needsSetup() ? config : config.filter((e) => e.key !== 'ADMIN_PASSWORD'), installer);
    }
  }

  /**
   * The provisioning reconcile's half (#1660, the sweep of #1172/#1653): what this issuer
   * recorded at provision, or `null` if it never was. Writes NOTHING.
   *
   * Everything `provisionInstance` delivers is the instance metadata plus optional config,
   * and a reconcile carries neither — its body names a tenant and a scope and nothing more.
   * Re-running the provision would therefore overwrite `{slug, name}` with nothing, so this
   * does the part of a reconcile that is true of this vertical instead: the DO is awake,
   * which means its constructor has run against the CURRENT code — the schema brought to
   * this version, the console client seeded — and the caller learns whether the install it
   * is about to write a receipt for is one this issuer knows.
   */
  async reconcileInstance(): Promise<InstanceMeta | null> {
    return this.instanceMeta() ?? null;
  }

  /**
   * A preview's own client (#1704, `preview-clients.ts`) — check, mint, retire. Each is the
   * far end of a platform-gated `/internal/preview-client*` call and answers only for THIS
   * instance: the call names a tenant and a scope, and both must be what `provisionInstance`
   * recorded here. The platform secret proves the caller is the platform, never which tenant
   * the platform is acting for, so without this a tenant's preview could be wired to another
   * tenant's issuer. A never-provisioned DO (a stray id) has no record and refuses everything.
   *
   * An app's machine client (#3134, `app-machine-clients.ts`) is addressed the same way and
   * refused the same way, so its two verbs go through the same gate.
   */
  private foreignCall(input: { tenantId: string; scopeId: string }): PreviewClientRefusal | null {
    const meta = this.instanceMeta();
    if (!meta || meta.tenantId !== input.tenantId || meta.scopeId !== input.scopeId) {
      return new PreviewClientRefusal(403, `scope ${input.scopeId} is not an issuer of tenant ${input.tenantId}`);
    }
    return null;
  }

  private async previewCall<T>(input: { tenantId: string; scopeId: string }, fn: () => Promise<T> | T): Promise<PreviewClientOutcome<T>> {
    const refused = this.foreignCall(input);
    if (refused) return { ok: false, status: refused.status, error: refused.message };
    try {
      return { ok: true, value: await fn() };
    } catch (e) {
      if (e instanceof PreviewClientRefusal) return { ok: false, status: e.status, error: e.message };
      throw e;
    }
  }

  async checkPreviewClient(input: PreviewClientCheck): Promise<PreviewClientOutcome<PreviewClientClaim>> {
    return this.previewCall(input, () => ({ claimed: claimsParent(this.ctx.storage.sql, input) }));
  }

  async mintPreviewClient(input: PreviewClientMint): Promise<PreviewClientOutcome<MintedPreviewClient>> {
    return this.previewCall(input, () =>
      mintPreviewClient(this.ctx.storage.sql, this.registerClient('the preview client'), input, (fn) =>
        this.ctx.storage.transactionSync(fn),
      ),
    );
  }

  async retirePreviewClients(input: PreviewClientRetire): Promise<PreviewClientOutcome<RetiredPreviewClients>> {
    return this.previewCall(input, async () => {
      const sql = this.ctx.storage.sql;
      return forgetThenRemove(
        this.people(),
        previewRetireTargets(sql, input).targets,
        () => this.ctx.storage.transactionSync(() => retirePreviewClients(sql, input)),
        (retired) => retired.deleted,
      );
    });
  }

  /**
   * Ensure an app's machine client (#3134). The ceiling is this issuer's `MACHINE_SCOPES` as it
   * stands for this call, so a scope the operator has not allowed is answered as withheld and
   * never granted.
   */
  async ensureMachineClient(input: MachineClientEnsure): Promise<PreviewClientOutcome<EnsuredMachineClient>> {
    return this.previewCall(input, () =>
      ensureMachineClient(
        this.ctx.storage.sql,
        this.registerClient("the app's machine client"),
        input,
        machineScopesOf(this.effectiveCfg()[MACHINE_SCOPES]).scopes,
        (fn) => this.ctx.storage.transactionSync(fn),
      ),
    );
  }

  /** Pause the app's machine client while the app is suspended, or resume it (#3134). */
  async pauseMachineClient(input: MachineClientPause): Promise<PreviewClientOutcome<PausedMachineClient>> {
    return this.previewCall(input, () => this.ctx.storage.transactionSync(() => pauseMachineClient(this.ctx.storage.sql, input)));
  }

  async removeMachineClient(input: MachineClientRemove): Promise<PreviewClientOutcome<RemovedMachineClient>> {
    return this.previewCall(input, async () => {
      const sql = this.ctx.storage.sql;
      return forgetThenRemove(
        this.people(),
        [machineClientTarget(sql, input)],
        () => this.ctx.storage.transactionSync(() => removeMachineClient(sql, input)),
        (removed) => [removed.removed],
      );
    });
  }

  /**
   * A managed tenant's sign-in client (#3202, D-72, #3261, `managed-clients.ts`): ensure it, pause
   * it while its app is archived, or remove it with its place and redirect record. Addressed and refused like the machine client.
   */
  async ensureManagedClient(input: ManagedClientEnsure): Promise<PreviewClientOutcome<EnsuredManagedClient>> {
    return this.previewCall(input, async () => {
      const drop = this.placeDrops();
      const ensured = await ensureManagedClient(
        this.ctx.storage.sql,
        this.registerClient("the managed tenant's client"),
        input,
        (fn) => this.ctx.storage.transactionSync(fn),
        Date.now(),
        drop,
      );
      await this.drainPlaceDrops();
      return ensured;
    });
  }

  async pauseManagedClient(input: ManagedClientPause): Promise<PreviewClientOutcome<PausedManagedClient>> {
    return this.previewCall(input, () => this.ctx.storage.transactionSync(() => pauseManagedClient(this.ctx.storage.sql, input)));
  }

  async removeManagedClient(input: ManagedClientRemove): Promise<PreviewClientOutcome<RemovedManagedClient>> {
    return this.previewCall(input, async () => {
      const sql = this.ctx.storage.sql;
      const drop = this.placeDrops();
      const removed = await forgetThenRemove(
        this.people(),
        [managedClientTarget(sql, input)],
        () => this.ctx.storage.transactionSync(() => removeManagedClient(sql, input, Date.now(), drop)),
        (result) => [result.removed],
      );
      await this.drainPlaceDrops();
      return removed;
    });
  }

  /**
   * The studio's sign-in client for one tenant (D-94, `managed-clients.ts`): ensure it, or remove it.
   * Addressed and refused like the managed tenant's client.
   */
  async ensureStudioClient(input: StudioClientEnsure): Promise<PreviewClientOutcome<EnsuredManagedClient>> {
    return this.previewCall(input, () =>
      ensureStudioClient(this.ctx.storage.sql, this.registerClient("the studio's client"), input, (fn) =>
        this.ctx.storage.transactionSync(fn),
      ),
    );
  }

  async removeStudioClient(input: StudioClientRemove): Promise<PreviewClientOutcome<RemovedStudioClient>> {
    return this.previewCall(input, async () => {
      const sql = this.ctx.storage.sql;
      return forgetThenRemove(
        this.people(),
        [studioClientTarget(sql, input)],
        () => this.ctx.storage.transactionSync(() => removeStudioClient(sql, input)),
        (removed) => [removed.removed],
      );
    });
  }

  /**
   * Dynamic client registration, in-process: the plugin's own `/oauth2/register`, the endpoint
   * the dashboard's install-time registration POSTs to. So a preview's client is registered by
   * exactly the code an app's is — the plugin mints the id, hashes the secret and judges the
   * URIs. A platform call has no request origin, and registration does not depend on one.
   * `what` names the client in a refusal, since an app's machine client registers here too.
   */
  private registerClient(what: string): RegisterClientFn {
    const origin = this.env.PUBLIC_ORIGIN ?? 'https://preview-client.platform.invalid';
    const auth = this.auth(origin);
    return async (body) => {
      const res = await auth.handler(
        new Request(`${origin}/api/auth/oauth2/register`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
      const out = (await res.json().catch(() => null)) as
        | { client_id?: string; client_secret?: string; error_description?: string; error?: string }
        | null;
      if (!res.ok || !out?.client_id || !out.client_secret) {
        const why = out?.error_description ?? out?.error ?? `status ${res.status}`;
        throw new PreviewClientRefusal(400, `the issuer refused the registration of ${what}: ${why}`);
      }
      return { client_id: out.client_id, client_secret: out.client_secret };
    };
  }

  /**
   * Upsert per-instance config (vertical-auth-detach.md §2.2) — the delivery half of
   * the dashboard's Env tab, arriving via the platform-gated `/internal/configure`.
   * Stored under `cfg:<key>` in this DO's own config table and overlaid over worker env
   * by `effectiveCfg()`, so a hosted instance is configured per-scope while a standalone
   * deploy keeps using `wrangler` vars/secrets. Key-by-key upserts (never a replace), so
   * partial deliveries compose. Seeding the bootstrap admin re-runs afterward: config
   * delivering `ADMIN_EMAIL`/`ADMIN_PASSWORD` is exactly how a hosted instance gets its
   * deterministic first admin (the seed itself stays guarded on a single-use completion marker).
   */
  async setInstanceConfig(entries: ConfigEntry[], installer?: string): Promise<{ socialRelayRefused: SocialRelayRefusal | null }> {
    if (!entries.some((entry) => entry.key === 'ADMIN_PASSWORD')) return this.applyConfig(entries);
    // Keep authorization, the settings write and Better Auth's asynchronous work under
    // one input gate. Return refusals across the gate so a bad request cannot reset the DO.
    const result = await this.ctx.blockConcurrencyWhile(async () => {
      const row = [...this.ctx.storage.sql.exec("SELECT value FROM config WHERE key = 'installer'")][0];
      // Older installs rely on the dashboard's original created_by check.
      if (!installer || !this.instanceMeta() || (row && !secretMatches(installer, String(row.value)))) {
        return 'Installer confirmation required.';
      }
      if (!this.needsSetup()) return 'Administrator setup is already complete.';
      // Before the administrator is created, since a person in this object would refuse it.
      const switched = this.switchPartitions(entries);
      if (typeof switched === 'string') return switched;
      try {
        const values = Object.fromEntries(entries.map(({ key, value }) => [key, value]));
        await this.seedAdmin(values.ADMIN_EMAIL, values.ADMIN_PASSWORD, values);
        return await this.applyConfig(entries);
      } catch {
        return 'Could not create the administrator. Check the email and password and save again.';
      }
    });
    if (typeof result === 'string') throw new Error(result);
    return result;
  }

  /**
   * Turn this issuer's partition switch on, when the delivery carries `substrat:partitions` (K-71,
   * `src/partition-switch.ts`): its refusal, or `undefined`. Again on a switch already on at that
   * count, it does nothing.
   */
  private switchPartitions(entries: ConfigEntry[]): string | undefined {
    const entry = entries.findLast((e) => e.key === PARTITIONS_ENTRY);
    if (entry === undefined) return undefined;
    if (!this.env.AUTH_PARTITION) return 'This entry binds no partitions.';
    try {
      const turnedOn = this.ctx.storage.transactionSync(() => {
        const on = switchOnPartitions(this.ctx.storage.sql, entry.value);
        // From here on people are deleted in other objects: this one stops claiming a record.
        recordErasures(this.ctx.storage.sql);
        return on;
      });
      if (turnedOn) log.info('partition switch on', { count: Number(entry.value) });
      return undefined;
    } catch (error) {
      if (error instanceof PartitionSwitchRefused) return error.message;
      throw error;
    }
  }

  private async applyConfig(entries: ConfigEntry[]): Promise<{ socialRelayRefused: SocialRelayRefusal | null }> {
    // First, and on its own: the rest of the delivery is applied to people wherever this leaves them.
    const switchRefused = this.switchPartitions(entries);
    if (switchRefused !== undefined) throw new Error(switchRefused);
    // `substrat:resources:<scope>` is not config but the platform's registration of a
    // vertical's MCP endpoint (#1619, `resources.ts`). It becomes rows in `oauth_resource`,
    // which is the registry the plugin reads, and is NOT also kept as a `cfg:` row: one
    // source of truth, so the two cannot disagree. Every such entry is parsed before
    // anything is written, so a malformed one refuses the whole delivery.
    const resources = entries.filter((e) => isResourcesEntry(e.key)).map((e) => parseResourcesEntry(e.key, e.value));
    // `substrat:places:<tenant>` is the same kind of entry for a login's places (#1670,
    // `places.ts`): the platform's registration of which of a team's apps sign in here. Rows
    // in `place_app`, never a `cfg:` row, and parsed up front for the same reason.
    const places = entries.filter((e) => isPlacesEntry(e.key)).map((e) => parsePlacesEntry(e.key, e.value));
    // `substrat:delegations:<host scope>` likewise (#1824, `delegations.ts`): which apps may act
    // for the host's users. Rows in `delegation_grant`, which token exchange re-reads on every
    // request, and never a `cfg:` row.
    const delegations = entries
      .filter((e) => isDelegationsEntry(e.key))
      .map((e) => parseDelegationsEntry(e.key, e.value));
    // `substrat:social-relay` likewise (#1544, `social-relay.ts`): this install's client at the
    // platform's social relay, which becomes `<upstream>-relay` rows in `identity_provider`.
    // It carries a client secret, which is one more reason it is never a `cfg:` row.
    const socialRelay = entries.filter((e) => isSocialRelayEntry(e.key)).map((e) => parseSocialRelayEntry(e.value));
    // `substrat:redirects:<app>` likewise (#2904, `client-redirects.ts`): the hostnames an app's
    // client answers on, which become that client's callback and post-logout URIs.
    const redirects = entries
      .filter((e) => isClientRedirectsEntry(e.key))
      .map((e) => parseClientRedirectsEntry(e.key, e.value));
    // `substrat:outside-clients:<app>` (#4395, `outside-clients.ts`): which outside apps the app's
    // tenant lets reach its API. Unlike the entries above it IS kept as its `cfg:` row, which the
    // token decisions read; it is only validated here, so a malformed one refuses the delivery.
    for (const e of entries) if (isOutsideClientsEntry(e.key)) parseOutsideClientsEntry(e.key, e.value);
    const config = entries.filter(
      (e) =>
        !isResourcesEntry(e.key) &&
        !isPlacesEntry(e.key) &&
        !isDelegationsEntry(e.key) &&
        !isSocialRelayEntry(e.key) &&
        !isClientRedirectsEntry(e.key) &&
        e.key !== PARTITIONS_ENTRY,
    );
    // ONE transaction for the whole delivery. DO SQLite commits each `exec` on its own
    // unless it is wrapped, so a statement that fails halfway through a multi-host
    // un-registration would leave part of the set removed, and a deleted app has no later
    // reconcile to finish the job. `transactionSync` rolls every write back on a throw.
    // It is synchronous, which is why the admin seed, which awaits, stays outside it.
    const now = Date.now();
    const drop = this.placeDrops();
    const synced = this.ctx.storage.transactionSync(() => {
      const results = resources.map((delivery) => ({
        app: delivery.appScopeId,
        ...syncPlatformResources(this.ctx.storage.sql, delivery, now),
      }));
      const placeResults = places.map((delivery) => ({
        tenant: delivery.tenantId,
        ...syncPlaceRegistrations(this.ctx.storage.sql, delivery, now, drop),
      }));
      const delegationResults = delegations.map((delivery) => ({
        host: delivery.hostAppScopeId,
        ...syncDelegations(this.ctx.storage.sql, delivery, now),
      }));
      const socialRelayResults = socialRelay.map((delivery) => syncSocialRelay(this.ctx.storage.sql, delivery));
      const redirectResults = redirects.map((delivery) => syncClientRedirects(this.ctx.storage.sql, delivery, now));
      putDeliveredConfig(this.ctx.storage.sql, config.filter((e) => e.key !== 'ADMIN_PASSWORD'));
      return { results, placeResults, delegationResults, socialRelayResults, redirectResults };
    });
    // The platform's switch-off is not refused: the relay has already stopped serving the
    // provider. What it left nobody able to sign in to is said here and in the client list.
    // Before the drain, which can fail: the delivery sent again finds the provider already off
    // and has nothing left to report.
    for (const { switchedOff } of synced.socialRelayResults) {
      if (!switchedOff.length) continue;
      const offered = this.offeredProviders();
      const lost = clientsLosingSignIn(this.ctx.storage.sql, [...offered, ...switchedOff.map((id) => ({ id, label: id }))], offered);
      if (lost.length) log.warn('applications left with no sign-in method', { switchedOff, clients: lost.map((l) => l.clientId) });
    }
    await this.drainPlaceDrops();
    for (const sync of synced.redirectResults) {
      if (sync.added.length || sync.removed.length) log.info('client redirects synced', { sync });
    }
    // Logged only once committed, so a line never describes writes that rolled back.
    for (const sync of synced.results) {
      if (sync.added.length || sync.removed.length || sync.operatorOwned.length) {
        log.info('platform resources synced', { sync });
      }
    }
    for (const sync of synced.placeResults) {
      if (sync.registered.length || sync.updated.length || sync.cleared.length) {
        log.info('place registrations synced', { sync });
      }
    }
    for (const sync of synced.delegationResults) {
      if (sync.granted.length || sync.updated.length || sync.revoked.length) {
        log.info('delegation grants synced', { sync });
      }
    }
    for (const sync of synced.socialRelayResults) {
      if (sync.refused || sync.created.length || sync.switchedOff.length || sync.operatorOwned.length) {
        log.info('social relay providers synced', { sync });
      }
    }
    return { socialRelayRefused: synced.socialRelayResults.find((sync) => sync.refused)?.refused ?? null };
  }

  /**
   * The instance's live config: worker env (resolved through the declared env-spec)
   * overlaid with per-instance `cfg:` rows — instance config wins, and only DECLARED
   * keys are read, so a stray delivered key can never reach Better Auth. The merge is
   * the shared `resolveScopedEnvSpec` (contracts); this method only supplies the
   * delivered map from THIS DO's own `cfg:` storage.
   */
  private effectiveCfg(pending?: Record<string, string>): Record<string, string | undefined> {
    const delivered = deliveredConfig(this.ctx.storage.sql, AUTH_SERVER_ENV);
    return resolveScopedEnvSpec(AUTH_SERVER_ENV, this.env as Record<string, unknown>, { ...delivered, ...pending }).values;
  }

  /** Set by `destroyStorage`: this instance has no tables any more, so its alarm does nothing. */
  #wiped = false;

  /** Going back to an earlier point (`rewind.ts`): whether this issuer is open, and the staff doors. */
  private readonly rewind = new RewindDoor({
    storage: this.ctx.storage,
    pit: () => this.pointInTime(),
    keeper: () => this.keeper(),
    hosted: () => this.instanceMeta() !== undefined,
    verifiedOnly: () => databaseConnectionSettings(this.ctx.storage.sql, this.effectiveCfg()).requireEmailVerification,
    restart: () => this.restartSoon(),
    now: Date.now,
  });

  private pointInTime(): PointInTime {
    const storage = this.ctx.storage;
    return { current: () => storage.getCurrentBookmark(), restore: (bookmark) => storage.onNextSessionRestoreBookmark(bookmark) };
  }

  /** The object beside this one that a rewind does not touch (`rewind-keeper.ts`). */
  private keeper(): KeeperRpc | undefined {
    const ns = this.env.AUTH_PARTITION;
    return ns && (ns.get(ns.idFromName(keeperName(this.ctx.id.toString()))) as KeeperRpc);
  }

  /** After the answer under way: an abort at once would take it along. */
  private restartSoon(): void {
    setTimeout(() => this.ctx.abort('the issuer restarts to go back to an earlier point'), 100);
  }

  /** One staff door: this issuer's own scope only, and a refusal as a value. */
  private async rewindCall<T>(at: { tenantId: string; scopeId: string }, fn: (door: RewindDoor) => Promise<T>): Promise<IssuerRewindOutcome<T>> {
    if (this.ownsScope(at.tenantId, at.scopeId) !== true) return { ok: false, status: 403, error: `scope ${at.scopeId} is not the instance this issuer recorded` };
    try {
      return { ok: true, value: await fn(this.rewind) };
    } catch (error) {
      if (error instanceof RewindRefused) return { ok: false, status: error.status, error: error.message };
      throw error;
    }
  }

  async rewindState(at: IssuerRewindAddress): Promise<IssuerRewindOutcome<IssuerRewindState>> {
    return this.rewindCall(at, (door) => door.state());
  }

  async rewindCheck(input: IssuerRewindCheck): Promise<IssuerRewindOutcome<IssuerPoint>> {
    return this.rewindCall(input, (door) => door.check(input.pointId));
  }

  async rewindPoint(input: IssuerPointTake): Promise<IssuerRewindOutcome<IssuerPoint>> {
    return this.rewindCall(input, (door) => door.recordPoint(input.reason));
  }

  async rewindStart(input: IssuerRewindStart): Promise<IssuerRewindOutcome<IssuerRewindStarted>> {
    return this.rewindCall(input, (door) => door.start(input));
  }

  async rewindSettle(input: IssuerRewindSettle): Promise<IssuerRewindOutcome<IssuerRewindSettled>> {
    return this.rewindCall(input, (door) => door.settle(input.rewindId));
  }

  async rewindEnd(input: IssuerRewindEnd): Promise<IssuerRewindOutcome<IssuerRewindEnded>> {
    return this.rewindCall(input, async (door) => {
      const ended = await door.end(input.keep);
      // The alarm did nothing while this was closed, and may have been restored to any time.
      this.pruneAlarmAt = Date.now() + PRUNE_DEFAULTS.intervalMs;
      await this.rearmAlarm();
      return ended;
    });
  }

  /** When this object's alarm is set for, as last read or set here: `undefined` until read. */
  private pruneAlarmAt: number | null | undefined;

  /**
   * Make sure an issuer that is in use prunes at least every `intervalMs` (K-71,
   * `expiry-prune.ts`). After the first read per instance this is a comparison in memory, and
   * a `setAlarm` at most once an interval; it reads no table. An idle issuer is never armed
   * from here, only by its own last run, for the moment its next row expires (D-79).
   */
  private async armPrune(now: number): Promise<void> {
    if (this.pruneAlarmAt != null && this.pruneAlarmAt <= now + PRUNE_DEFAULTS.intervalMs) return;
    if (pruneSettingsOf(this.effectiveCfg()).mode === 'off') return;
    if (this.pruneAlarmAt === undefined) {
      this.pruneAlarmAt = await this.ctx.storage.getAlarm();
      if (this.pruneAlarmAt !== null && this.pruneAlarmAt <= now + PRUNE_DEFAULTS.intervalMs) return;
    }
    const at = now + PRUNE_DEFAULTS.intervalMs;
    // The alarm is shared with a handoff's retry (#3695): one waiting keeps its earlier time.
    const due = (await this.handoffStorage().getState())?.due;
    await this.ctx.storage.setAlarm(due !== undefined && due < at ? due : at);
    this.pruneAlarmAt = at;
  }

  /**
   * #3695: make sure the alarm fires by `at`, for a handoff's retry. The alarm is shared with the
   * prune: an earlier one is kept, and the prune's own time stays in `pruneAlarmAt`, so the prune
   * does not run on an alarm that was the handoff's.
   */
  private async armAlarmBy(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (this.#wiped || (current !== null && current <= at)) return;
    await this.ctx.storage.setAlarm(at);
  }

  /**
   * #3695: after a handoff, the alarm is what is next: the prune's own time, a handoff retry still
   * waiting, a place drop still queued (K-71), or the day a settled mail's address is due (`mailArmedBy`), whichever is
   * first. A prune time this object has not read is left as it stands.
   */
  private async rearmAlarm(): Promise<void> {
    const due = (await this.handoffStorage().getState())?.due;
    const prune = this.pruneAlarmAt;
    const drops = pendingDrops(this.ctx.storage.sql) > 0 ? Date.now() + PLACE_DROP_RETRY_MS : undefined;
    const next = [due, typeof prune === 'number' ? prune : undefined, drops, this.mailArmedBy].filter((v): v is number => v !== undefined);
    if (next.length) await this.ctx.storage.setAlarm(Math.min(...next));
    else if (prune === null) await this.ctx.storage.deleteAlarm();
  }

  /**
   * The alarm: a handoff retry that is due, the place drops still queued, then the prune. The prune
   * keeps its own time when the alarm was a due retry's and the prune's time is still ahead; any
   * other alarm runs it.
   */
  override async alarm(): Promise<void> {
    if (this.#wiped) return;
    // A rewound issuer's mail and drops are cancelled, not sent (`rewindEnd` sets the alarm again).
    const gate = await this.rewind.gate();
    if (gate === 'rewound') return;
    if (gate !== 'open') return this.ctx.storage.setAlarm(Date.now() + ASK_AGAIN_MS);
    const now = Date.now();
    // Not rethrown: the runtime would retry at once and again. `rearmAlarm` retries what is left.
    await this.drainPlaceDrops().catch((error: unknown) => log.error('place drop retry failed', { error }));
    const retry = handoffDue(await this.handoffStorage().getState(), now);
    if (retry) await this.handOffNow().catch((error: unknown) => log.error('delivery handoff retry failed', { error }));
    if (!(retry && this.pruneAlarmAt != null && this.pruneAlarmAt > now)) await this.prunePass(now);
    await this.rearmAlarm();
  }

  /** The prune's run: bounded batches, the counts logged, then re-armed for what is next. */
  private async prunePass(now: number): Promise<void> {
    // The addresses of settled mail that are due, whatever the prune's mode: the alarm then fires again by the next.
    let mailDue: number | null;
    try {
      mailDue = this.ctx.storage.transactionSync(() => clearDueRecipients(this.ctx.storage.sql, new Date(now)));
      this.mailClearedAt = now;
    } catch (error) {
      log.error('settled mail addresses could not be cleared', { error });
      mailDue = now + PRUNE_DEFAULTS.intervalMs;
    }
    this.mailArmedBy = undefined;
    const settings = pruneSettingsOf(this.effectiveCfg());
    if (settings.mode === 'off') {
      if (mailDue !== null) await this.ctx.storage.setAlarm(mailDue);
      this.pruneAlarmAt = mailDue;
      return;
    }
    let next: number | null;
    try {
      const result = pruneExpired(this.ctx.storage.sql, now, { mode: settings.mode, graceMs: settings.graceMs });
      log.info(settings.mode === 'on' ? 'expired rows pruned' : 'expired rows counted, none deleted', {
        mode: settings.mode,
        graceHours: settings.graceMs / 3_600_000,
        counts: result.counts,
        more: result.more,
      });
      next = nextPruneAlarm(this.ctx.storage.sql, now, settings.graceMs, result.more);
    } catch (error) {
      // Not rethrown: the runtime would retry at once and again. The next interval retries it.
      log.error('expired-row prune failed', { error });
      next = now + PRUNE_DEFAULTS.intervalMs;
    }
    if (mailDue !== null && (next === null || mailDue < next)) next = mailDue;
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
    this.pruneAlarmAt = next;
  }

  /**
   * Read-only introspection of THIS issuer's SQLite (§5.4's admin-query RPC) — the
   * dashboard Data tab, arriving via the platform-gated `/internal/tables` routes.
   * Secret-bearing columns (password hashes, tokens, JWKS private keys, the signing
   * secret) are redacted inside the DO, before anything crosses its boundary.
   */
  async introspectTables(): Promise<ScopeTable[]> {
    return introspectTables(this.ctx.storage.sql);
  }

  async introspectTable(table: string, limit: number, offset: number): Promise<ScopeTablePage> {
    return introspectTable(this.ctx.storage.sql, table, limit, offset);
  }

  /**
   * The COMPLETE dump of this issuer's SQLite (#590) — full fidelity, secrets included,
   * because a dump exists to rebuild the issuer elsewhere (see `dump.ts` for why it must
   * NOT redact). Arrives via the platform-gated `/internal/export`; the control-plane
   * route in front is the gate, the auditor, and the default masker.
   */
  async exportDump(): Promise<ScopeDumpTable[]> {
    // This object's SQLite holds none of a partitioned issuer's people: a dump of it alone would
    // read as complete and rebuild an issuer with nobody in it. Exporting the partitions is not built.
    if (this.partitions()) throw new Error('export is not built for an issuer whose people are in partitions');
    return exportDump(this.ctx.storage.sql);
  }

  /** What this object, its nonce store's only writer, remembers between claims (#5385). */
  private readonly wireNonceMemo: WireNonceMemo = {};

  /** Spend a signed platform call's nonce in this issuer's own store (K-58, `wire-nonces.ts`). */
  async claimWireNonce(nonce: string, until: number): Promise<boolean> {
    return claimIssuerNonce(this.ctx.storage, nonce, until, Math.floor(Date.now() / 1000), this.wireNonceMemo);
  }

  /**
   * Wipe this issuer's storage irreversibly (#590) — the vertical's half of a reap or a
   * data-carrying rebind, via the platform-gated `/internal/delete-scope`. The refusals
   * (backup-first, directory cleanup) live on the control plane, which calls this before
   * deleting the directory row; this DO just destroys its own bytes. After deleteAll the
   * instance is inert; a stray re-open re-runs the constructor against empty storage and
   * mints a fresh signing secret for a schema no directory row points at.
   */
  async destroyStorage(): Promise<void> {
    // A partitioned issuer's people go first, in every partition: if one fails, this object still
    // knows where they are, and the reap is run again. Wiped already, only the keeper is left.
    const on = this.#wiped ? undefined : this.partitions();
    if (on) {
      const issuer = this.ctx.id.toString();
      await Promise.all(
        Array.from({ length: on.count }, (_, index) =>
          (on.ns.get(on.ns.idFromName(partitionName(issuer, on.count, index))) as PartitionRpc).destroyStorage(),
        ),
      );
    }
    this.#wiped = true;
    await wipe(this.ctx.storage);
    // Always, since rewound storage may not know that there is a keeper; and last, so an issuer that is
    // closed stays closed when its own wipe fails. The platform asks again until all of it went.
    await this.keeper()?.destroyStorage();
  }

  /**
   * The DO's bindings for `exchangeToken`: this issuer's own client authentication, keys and
   * clock. Verification is by the JWKS the issuer publishes, read in-process from the plugin's
   * own endpoint, so it trusts exactly the keys a relying party would; and it checks the
   * signature ONLY, because `token-exchange.ts` judges every claim against one clock.
   */
  private async tokenExchange(auth: ReturnType<typeof buildAuth>, origin: string, request: Request): Promise<Response> {
    const form = new URLSearchParams(await request.text());
    // The same issuer the plugin stamps into its own tokens (`jwt({ jwt: { issuer: baseURL } })`).
    const issuer = this.effectiveCfg().PUBLIC_ORIGIN ?? origin;
    const jwks = (await (await auth.handler(new Request(`${origin}/api/auth/jwks`))).json()) as JSONWebKeySet;
    const keys = createLocalJWKSet(jwks);
    const answer = await exchangeToken(
      {
        sql: this.ctx.storage.sql,
        people: this.people(),
        issuer,
        // #3360: the person exchange, off unless this issuer's setting says `on`.
        personExchange: this.effectiveCfg()['MCP_PERSON_EXCHANGE']?.trim().toLowerCase() === 'on',
        // The audience Better Auth adds for `openid`, read off the same context it mints from.
        userinfoAudience: `${(await auth.$context).baseURL}/oauth2/userinfo`,
        nowSeconds: Math.floor(Date.now() / 1000),
        // A person exchange's check is held to its person's own limit (`personLimit`), never in the client's count.
        authenticate: (clientId, secret, count) =>
          authenticateClient(
            this.ctx.storage.sql,
            (r) => {
              const carried = carryAddress(r, request);
              return auth.handler(count === 'person' ? uncountedForClient(carried) : carried);
            },
            origin,
            clientId,
            secret,
          ),
        personLimit: personExchangeLimit(this.#exactLimits),
        verify: async (token) => {
          try {
            const { payload } = await compactVerify(token, keys);
            const claims: unknown = JSON.parse(new TextDecoder().decode(payload));
            return claims && typeof claims === 'object' && !Array.isArray(claims) ? (claims as Record<string, unknown>) : null;
          } catch {
            return null;
          }
        },
        sign: async (payload) => (await auth.api.signJWT({ body: { payload } })).token,
        log: (line) => log.info(line),
      },
      form,
      request.headers.get('authorization'),
    );
    const headers: Record<string, string> = { 'content-type': 'application/json', 'cache-control': 'no-store', pragma: 'no-cache' };
    if (answer.wwwAuthenticate) headers['www-authenticate'] = answer.wwwAuthenticate;
    if (answer.retryAfter !== undefined) headers['retry-after'] = String(answer.retryAfter);
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers });
  }

  /** Older issuers have no completion marker. Ordinary accounts do not occupy the admin seat. */
  private needsSetup(): boolean {
    const sql = this.ctx.storage.sql;
    return ![...sql.exec("SELECT 1 FROM config WHERE key = 'admin_initialized'")].length &&
      ![...sql.exec("SELECT 1 FROM user WHERE role = 'admin' LIMIT 1")].length;
  }

  async issuerState(): Promise<IssuerState> {
    const needsSetup = this.needsSetup();
    return {
      needsSetup,
      signupEnabled: !needsSetup && isTruthy(this.effectiveCfg()[ALLOW_SIGNUP]),
      providers: this.offeredProviders(),
    };
  }

  /**
   * Every sign-in button this issuer could draw: the enabled upstream rows, plus BankID when
   * it is both configured and presentable. The issuer-wide answer — a client's own policy
   * narrows it (`sign-in-policy.ts`), and both readers below go through here so the two
   * cannot come to disagree about what exists.
   */
  private offeredProviders(): { id: string; label: string }[] {
    const bankid = publicBankIdFrom(readBankIdConfig(this.ctx.storage.sql), this.bankidTransportKind());
    return [...publicProvidersFrom(readProviders(this.ctx.storage.sql)), ...(bankid ? [bankid] : [])];
  }

  /**
   * The DO's HTTP surface. Three `/__*` control paths — `/__session` resolves the request to
   * `{ sub, email, name, role }` (or null), `/__client-options` is the public per-client read
   * for the login/consent screens — the theme (`branding.ts`) and the sign-in methods that
   * client accepts (`sign-in-policy.ts`), which answer identically for an unknown and an
   * unconfigured client, so it needs no gate, and `/__admin/*` is the issuer's own admin API
   * (the relying-party registry + settings, `admin`-gated inside). Everything else is a
   * Better Auth request — sign-in, sign-up, the whole OIDC surface (discovery, authorize,
   * token, jwks, userinfo), and Better Auth's own admin API.
   */
  override async fetch(request: Request): Promise<Response> {
    if ((await this.rewind.gate()) !== 'open') {
      return new Response(JSON.stringify(problemForStatus(503, ISSUER_CLOSED)), {
        status: 503, headers: { 'content-type': PROBLEM_CONTENT_TYPE, 'retry-after': '60', 'cache-control': 'no-store' },
      });
    }
    try {
      return await this.answer(request);
    } finally {
      this.ctx.waitUntil(this.rewind.daily().catch((error: unknown) => log.error('the point of the day was not recorded', { error })));
    }
  }

  private async answer(request: Request): Promise<Response> {
    this.watchLimits(Date.now());
    // One mail transport for the whole request, so it can say afterwards whether it wrote.
    const transport = this.transport();
    // Hosted, the platform tells the apps whose session ended here (`app-logouts.ts`). Standalone,
    // there is no platform to ask.
    const meta = this.instanceMeta();
    const origin = new URL(request.url).origin;
    const ended = meta ? this.endedHere(meta, origin) : undefined;
    let response: Response;
    let logouts = false;
    try {
      response = await this.serve(request, transport, ended);
    } finally {
      // On a throw as well: what ended before it has ended.
      if (meta && ended) logouts = this.storeLogouts(origin, meta, ended);
    }
    const mailed = transport instanceof IntentEmailTransport && transport.written;
    if (!mailed && !logouts) return response;
    // #3695: live, the new row is handed to the app's broker: metadata only, never the mail. A logout
    // is not the broker's: the platform's drain holds only mail for it, and delivers a logout itself.
    if (mailed) await this.armHandoff().catch((error: unknown) => log.error('delivery handoff: arming failed', { error }));
    // #3374: this request wrote something for the platform to send. The response asks the router for a
    // drain of this scope now (`PLATFORM_REQUEST_HEADER`, as a kernel scope's response does); the
    // router strips the flag before the browser sees it. Lost, the pass sends it within 15 minutes.
    const scope = meta?.scopeId ?? '1';
    // Re-made, because a response another handler built may have headers that cannot be changed.
    const flagged = new Response(response.body, response);
    flagged.headers.set(PLATFORM_REQUEST_HEADER, scope);
    return flagged;
  }

  /** What one request ends. A person whose rows are already gone is stored as they are noted. */
  private endedHere(meta: InstanceMeta, origin: string): EndedHere {
    return new EndedHere(this.people(), (end) => {
      try {
        return this.ctx.storage.transactionSync(() => keepWaiting(this.ctx.storage.sql, meta.tenantId, end, Date.now(), origin));
      } catch (error) {
        log.error('back-channel logout: not stored at once; tried again as the request ends', { error });
        return undefined;
      }
    });
  }

  /** Store what the request ended, for the platform to deliver; whether any app is to be told. */
  private storeLogouts(origin: string, meta: InstanceMeta, ended: EndedHere): boolean {
    // Nearly every request ends nothing.
    if (ended.ends().length === 0 && ended.kept.size === 0) return false;
    return storeLogouts(this.logoutWriter(meta.tenantId), ended, origin);
  }

  private logoutWriter(tenantId: string): LogoutWriter {
    const pinned = this.effectiveCfg().PUBLIC_ORIGIN;
    // Built by the first signature: an instance is not free, and most calls sign nothing.
    let auth: ReturnType<AuthServerDO['auth']> | undefined;
    return {
      sql: this.ctx.storage.sql,
      tenantId,
      ...(pinned ? { pinned } : {}),
      sign: (claims) => signLogoutToken((auth ??= this.auth(String(claims.iss))), claims),
      transaction: (fn) => this.ctx.storage.transactionSync(fn),
      now: () => new Date(),
    };
  }

  private async serve(request: Request, transport: EmailTransport, ended?: EndedHere): Promise<Response> {
    // Never in the way of the request it rides on: a failed arm is retried by the next one.
    await this.armPrune(Date.now()).catch((error: unknown) => log.error('expired-row prune: arming failed', { error }));
    const url = new URL(request.url);
    const auth = this.auth(url.origin, this.needsSetup() ? { allowSignup: false } : undefined, transport, ended);
    const session = (headers: Headers): Promise<SessionSubject | null> =>
      auth.api.getSession({ headers }).then((s) => {
        const u = s?.user as { id: string; email?: string; name?: string; role?: string } | undefined;
        return u ? { sub: u.id, email: u.email ?? null, name: u.name ?? null, role: u.role ?? null } : null;
      });
    if (url.pathname === '/__session') return Response.json(await session(request.headers));
    // #3360: whether the app a consent is for may call the team's other apps as the person, so the
    // consent screen says so. Only for a signed-in person, and only for the pending authorize
    // request this issuer signed: its own client and resource, never ones the body names. One boolean.
    if (url.pathname === '/__consent-reach' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as { oauthQuery?: unknown } | null;
      const reaches =
        (await session(request.headers)) !== null &&
        (await consentReach(
          this.ctx.storage.sql,
          body?.oauthQuery,
          this.effectiveCfg()['MCP_PERSON_EXCHANGE']?.trim().toLowerCase() === 'on',
          async (query) => verifyOAuthQueryParams(query, (await auth.$context).secret),
        ));
      return Response.json({ reachesOtherApps: reaches }, { headers: { 'cache-control': 'no-store' } });
    }
    // A login's places (#1670, `places.ts`). The read takes its subject from the session and
    // nothing else; the report is a vertical's, held to the checks `places.ts` describes.
    if (url.pathname === '/__places' && request.method === 'GET') {
      return servePlaces(this.ctx.storage.sql, session, request.headers, this.people());
    }
    if (url.pathname === '/__places/report' && request.method === 'POST') {
      return serveReport({
        sql: this.ctx.storage.sql,
        handler: (r) => auth.handler(carryAddress(r, request)),
        origin: url.origin,
        body: await request.json().catch(() => null),
        transaction: (fn) => this.ctx.storage.transactionSync(fn),
        people: this.people(),
        settleDrop: this.people().inOneObject ? undefined : (appScopeId) => this.settlePlaceDrop(appScopeId),
        log: (line) => log.info(line),
      });
    }
    // RFC 8693 token exchange (#1824, `token-exchange.ts`). The worker sends a token-endpoint
    // POST here only when its `grant_type` is token exchange; every other grant reaches the
    // plugin's own `/oauth2/token` below, untouched.
    if (url.pathname === '/__token-exchange' && request.method === 'POST') {
      return this.tokenExchange(auth, url.origin, request);
    }
    // The Auth0 Management API subset (#3107, `management-api.ts`). Its audience must be a
    // registered resource before either token endpoint will mint for it.
    const issuer = () => this.effectiveCfg().PUBLIC_ORIGIN ?? url.origin;
    const machineScopes = () => machineScopesOf(this.effectiveCfg()[MACHINE_SCOPES]).scopes;
    if (url.pathname === '/__oauth-token' || url.pathname === '/api/auth/oauth2/token') {
      ensureManagementResource(this.ctx.storage.sql, issuer(), machineScopes());
      ensureScimResource(this.ctx.storage.sql, issuer(), machineScopes());
    }
    // Auth0's `POST /oauth/token`: the worker sends it here, and it becomes an ordinary request
    // to this issuer's own endpoint, token exchange included.
    if (url.pathname === '/__oauth-token' && request.method === 'POST') {
      const translated = await auth0TokenForm(request, (id) => tokenAuthMethodOf(this.ctx.storage.sql, id));
      if ('error' in translated) {
        return Response.json(translated.error, { status: 400, headers: { 'cache-control': 'no-store' } });
      }
      const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
      if (translated.authorization) headers.authorization = translated.authorization;
      // The caller's address goes along, so the token endpoint's limits count the caller.
      const forwarded = carryAddress(new Request(`${url.origin}/api/auth/oauth2/token`, {
        method: 'POST',
        headers,
        body: translated.form.toString(),
      }), request);
      return translated.form.get('grant_type') === TOKEN_EXCHANGE_GRANT_TYPE
        ? this.tokenExchange(auth, url.origin, forwarded)
        : auth.handler(forwarded);
    }
    if (url.pathname === '/api/v2' || url.pathname.startsWith('/api/v2/')) {
      return managementApiApp({
        sql: this.ctx.storage.sql,
        people: this.people(),
        verify: managementTokenVerifier(
          async () => (await auth.handler(new Request(`${url.origin}/api/auth/jwks`))).json() as Promise<JSONWebKeySet>,
          issuer(),
        ),
        machineScopes,
      }).fetch(request);
    }
    // The SCIM server (#2941, `scim.ts`): provisioning people ahead of their first sign-in.
    if (url.pathname === '/scim/v2' || url.pathname.startsWith('/scim/v2/')) {
      return scimApp({
        sql: this.ctx.storage.sql,
        verify: scimTokenVerifier(
          async () => (await auth.handler(new Request(`${url.origin}/api/auth/jwks`))).json() as Promise<JSONWebKeySet>,
          issuer(),
        ),
        machineScopes,
        issuer: issuer(),
        transaction: (fn) => this.ctx.storage.transactionSync(fn),
        people: this.people(),
        ...(ended ? { ended } : {}),
      }).fetch(request);
    }
    // The install's page template and this request's variables (#3350, `page-template-data.ts`).
    // The worker asks on every hosted page and renders the answer itself, so a slow or broken
    // template costs the request that drew it and never this object's other callers.
    if (url.pathname === '/__page-template') {
      const cfg = this.effectiveCfg();
      return Response.json(
        await pageTemplateFor(
          {
            sql: this.ctx.storage.sql,
            people: this.people(),
            cfg,
            secret: async () => (await auth.$context).secret,
            user: async () => {
              const subject = await session(request.headers);
              return subject ? { id: subject.sub, name: subject.name, email: subject.email } : null;
            },
            offeredProviders: () => this.offeredProviders(),
            tenantName: this.instanceMeta()?.name ?? null,
          },
          {
            path: request.headers.get(PAGE_PATH_HEADER) ?? '',
            search: url.search.slice(1),
            cookie: request.headers.get('cookie'),
            acceptLanguage: request.headers.get('accept-language'),
          },
        ),
      );
    }
    if (url.pathname === '/__client-options') {
      // No `client_id` is the console asking about ITSELF — the one caller with no relying
      // party to name. `clientIdOrConsole` is where that resolution lives, so this route and
      // the dev server's cannot come to disagree.
      const clientId = clientIdOrConsole(url.searchParams.get('client_id'));
      return Response.json({
        ...clientBranding(this.ctx.storage.sql, clientId, this.effectiveCfg()[ISSUER_THEME]),
        defaultLocale: issuerLocale(this.effectiveCfg()[ISSUER_LOCALE]),
        signIn: clientSignIn(this.ctx.storage.sql, clientId, this.offeredProviders()),
      });
    }
    if (url.pathname === '/__sign-in-route' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as { client_id?: unknown; identifier?: unknown } | null;
      const clientId = clientIdOrConsole(typeof body?.client_id === 'string' ? body.client_id : null);
      return Response.json(
        clientSignInRoute(this.ctx.storage.sql, clientId, this.offeredProviders(), typeof body?.identifier === 'string' ? body.identifier : ''),
      );
    }
    if (url.pathname.startsWith('/__admin')) {
      const api = new Hono().route(
        '/__admin',
        createAdminApi({
          sql: this.ctx.storage.sql,
          people: this.people(),
          session,
          effectiveCfg: () => this.effectiveCfg(),
          auth: () => auth.api as never,
          // The same list the login screen is drawn from, so the console's lock-out guard
          // (`console-client.ts`) judges a policy against what this runtime can actually
          // offer — BankID's mTLS binding included, which no SQL read could know about.
          offeredProviders: () => this.offeredProviders(),
          bankidTransport: (cfg) => this.bankidTransport(cfg),
          transaction: (fn) => this.ctx.storage.transactionSync(fn),
          indexHtml,
          ...(ended ? { ended } : {}),
          ...(this.socialRelayInstance()
            ? { socialRelayHeal: { claim: () => claimHeal(this.ctx.storage.sql, this.socialRelayInstance(), 'manual', new Date()) } }
            : {}),
        }),
      );
      return api.fetch(request);
    }
    return auth.handler(request);
  }
}

/**
 * The doors that answer nothing while this issuer is closed (`rewind-door.ts`). A public method in neither
 * this list nor {@link OPEN_WHILE_CLOSED} does not compile.
 */
const CLOSED_WITH_ISSUER = [
  'issuerState', 'provisionInstance', 'reconcileInstance', 'setInstanceConfig',
  'introspectTables', 'introspectTable', 'exportDump',
  'listPlatformRequests', 'listPlatformRequestHistory', 'settlePlatformRequest', 'deliveryModeState', 'intentDeliveryState',
  'claimSocialRelayHeal', 'recordSocialRelayHeal',
  'checkPreviewClient', 'mintPreviewClient', 'retirePreviewClients',
  'ensureMachineClient', 'pauseMachineClient', 'removeMachineClient',
  'ensureManagedClient', 'pauseManagedClient', 'removeManagedClient',
  'ensureStudioClient', 'removeStudioClient',
] as const satisfies readonly (keyof AuthServerDO)[];
/** `fetch` and `alarm` ask for themselves; `claimWireNonce` is asked before any signed call, the rewind's own too. */
const OPEN_WHILE_CLOSED = [
  'fetch', 'alarm', 'claimWireNonce', 'destroyStorage',
  'rewindState', 'rewindCheck', 'rewindPoint', 'rewindStart', 'rewindSettle', 'rewindEnd',
] as const satisfies readonly (keyof AuthServerDO)[];

type InNeither = Exclude<keyof AuthServerDO, keyof DurableObject | (typeof CLOSED_WITH_ISSUER | typeof OPEN_WHILE_CLOSED)[number]>;
true satisfies [InNeither] extends [never] ? true : InNeither;

type Door = (...args: unknown[]) => Promise<unknown>;
const doors = AuthServerDO.prototype as unknown as Record<string, Door> & { rewind: RewindDoor };
for (const name of CLOSED_WITH_ISSUER) {
  const door = doors[name]!;
  doors[name] = async function (this: typeof doors, ...args) {
    await this.rewind.refuseWhileClosed();
    return door.apply(this, args);
  };
}

// The callable-surface + session types live in `do-contract.ts` (no `cloudflare:workers`
// import there, so the HTTP layer and node tests can share them); re-exported for
// worker-build importers.
export type { AuthServerStub, SessionSubject, InstanceMeta } from './do-contract.js';

/**
 * One partition of a shared issuer (K-71, `docs/rfc/tenant-scale.md` §10), as its own Durable
 * Object: a slice of the issuer's people (users, accounts, sessions, tokens, consents,
 * verifications) and the claims that hash to it, in its own SQLite.
 *
 * It runs no Better Auth endpoint and holds no secret. The issuer object runs Better Auth and sends
 * each of its database queries here through the partitioned adapter (`src/partitioned-adapter.ts`,
 * `src/partition-rpc.ts`). This object answers it on its own Better Auth adapter, built over the
 * same plugin list the issuer's schema is emitted from (`scripts/gen-schema.mts`), so that a
 * plugin's fields map here exactly as they do there.
 *
 * **What expires is deleted** (K-71): a write arms this object's alarm, so a partition in use
 * prunes at least every `PRUNE_DEFAULTS.intervalMs`, and the alarm deletes the sessions, tokens,
 * verifications and token claims a day past their expiry, in the bounded batches the issuer
 * object's prune uses (`src/expiry-prune.ts`), then re-arms for the next row due, or not at all
 * when nothing here will expire. Unlike the issuer object's, this prune has no switch: a
 * partitioned issuer is itself the switch, and K-71 asks every partition to prune.
 *
 * Only an issuer whose partition switch is on addresses its partitions (`src/partition-switch.ts`);
 * every other issuer keeps everyone in its own object.
 */

/**
 * Wipe an object with its alarm. `deleteAll` alone keeps the alarm at this script's compatibility
 * date, and one that fires later wakes the object, whose constructor creates every table again.
 * Both are asked for before either is awaited, so nothing can arm one between them.
 */
async function wipe(storage: DurableObjectStorage): Promise<void> {
  await Promise.all([storage.deleteAlarm(), storage.deleteAll()]);
}

/** The queries that can leave a row that expires, and so arm the prune. */
const PARTITION_WRITES: ReadonlySet<QueryMethod> = new Set<QueryMethod>(['create', 'update', 'updateMany', 'incrementOne']);

const PARTITION_METHODS: ReadonlySet<string> = new Set<QueryMethod>([
  'create',
  'findOne',
  'findMany',
  'count',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
  'consumeOne',
  'incrementOne',
]);

/** A partition sends no mail: the issuer object does. */
const PARTITION_NO_MAIL = {
  send: async () => {
    throw new Error('a partition object sends no mail');
  },
};

export class AuthPartitionDO extends DurableObject implements PartitionRpc {
  #adapter: DBAdapter | undefined;
  /** Its people's locks (`src/person-locks.ts`): a person's writes, one at a time. */
  readonly #locks = new PersonLocks();
  /** When the alarm is set for, as last read or set here: `undefined` until read. */
  #alarmAt: number | null | undefined;
  /** Set by `destroyStorage`: this instance has no tables any more, and arms no alarm. */
  #wiped = false;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    ctx.blockConcurrencyWhile(async () => {
      for (const statement of PARTITION_STATEMENTS) ctx.storage.sql.exec(statement);
    });
  }

  /** Better Auth's adapter over this object's SQLite, with the options the schema is emitted from. */
  private adapter(): DBAdapter {
    if (!this.#adapter) {
      const database = drizzleAdapter(drizzle(this.ctx.storage, { schema }), { provider: 'sqlite', schema });
      // Only the plugin list shapes the adapter's mapping; the rest is never used here. The
      // secret is fresh per instance because nothing here signs, and a fixed one would read
      // as a credential.
      const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
      const auth = buildAuth({
        database,
        secret,
        baseURL: 'http://partition.invalid',
        trustedOrigins: [],
        transport: PARTITION_NO_MAIL,
        sender: { email: 'no-reply@partition.invalid' },
      });
      this.#adapter = database(auth.options as never);
    }
    return this.#adapter;
  }

  async query(method: QueryMethod, args: Record<string, unknown>): Promise<unknown> {
    if (!PARTITION_METHODS.has(method)) throw new Error(`a partition answers no '${String(method)}'`);
    const adapter = this.adapter() as unknown as Record<QueryMethod, (a: Record<string, unknown>) => Promise<unknown>>;
    const result = await adapter[method](args);
    if (PARTITION_WRITES.has(method)) await this.armPrune(Date.now());
    return result;
  }

  /** Make sure a partition in use prunes within `intervalMs`: a comparison in memory once read. */
  private async armPrune(now: number): Promise<void> {
    const by = now + PRUNE_DEFAULTS.intervalMs;
    if (this.#alarmAt != null && this.#alarmAt <= by) return;
    if (this.#alarmAt === undefined) {
      this.#alarmAt = await this.ctx.storage.getAlarm();
      if (this.#alarmAt !== null && this.#alarmAt <= by) return;
    }
    if (this.#wiped) return;
    await this.ctx.storage.setAlarm(by);
    this.#alarmAt = by;
  }

  /** The prune: bounded batches of what is a grace past its expiry, then re-armed for what is next. */
  override async alarm(): Promise<void> {
    // Handed over before the wipe took the alarm: its prune would fail on no tables, and re-arm.
    if (this.#wiped) return;
    const now = Date.now();
    const graceMs = PRUNE_DEFAULTS.graceHours * 3_600_000;
    const sql = this.ctx.storage.sql;
    let next: number | null;
    try {
      const rows = pruneExpired(sql, now, { mode: 'on', graceMs, kinds: PARTITION_PRUNE_KINDS });
      const claims = pruneExpiredClaims(sql, now - graceMs, PRUNE_DEFAULTS.batch, PRUNE_DEFAULTS.maxBatches);
      const more = rows.more || claims.more;
      log.info('partition: expired rows pruned', { counts: rows.counts, claims: claims.deleted, more });
      next = nextPruneAlarm(sql, now, graceMs, more, PARTITION_PRUNE_KINDS);
      const claimDue = more ? null : nextClaimExpiry(sql, now - graceMs);
      if (claimDue !== null) {
        const at = Math.max(claimDue + graceMs, now + PRUNE_DEFAULTS.minGapMs);
        next = next === null ? at : Math.min(next, at);
      }
    } catch (error) {
      // Not rethrown: the runtime would retry at once and again. The next interval retries it.
      log.error('partition: expired-row prune failed', { error });
      next = now + PRUNE_DEFAULTS.intervalMs;
    }
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
    this.#alarmAt = next;
  }

  async claimFind(kind: Claim, value: string): Promise<ClaimedBucket | undefined> {
    return findClaim(this.ctx.storage.sql, kind, value);
  }

  async claimPut(kind: Claim, value: string, bucket: ClaimedBucket, owner: ClaimOwner, expiresAt?: number): Promise<ClaimAnswer> {
    const claimed = putClaim(this.ctx.storage.sql, kind, value, bucket, owner, expiresAt);
    if (expiresAt !== undefined) await this.armPrune(Date.now());
    return claimed;
  }

  async claimRelease(kind: Claim, value: string, bucket: ClaimedBucket, owner: ClaimOwner): Promise<void> {
    releaseClaim(this.ctx.storage.sql, kind, value, bucket, owner);
  }

  async personOp(op: PersonOpName, args: readonly unknown[]): Promise<unknown> {
    // One transaction, so an operation writing several rows lands entirely or not at all.
    return this.ctx.storage.transactionSync(() => runPersonOp(this.ctx.storage.sql, op, args));
  }

  async lockAcquire(personId: string): Promise<string> {
    return this.#locks.acquire(personId);
  }

  /** One call to the keeper of an issuer's rewinds, in the one object of this class that is one (`rewind-keeper.ts`). */
  async keeperCall(op: KeeperOp, args: readonly unknown[]): Promise<unknown> {
    if (!KEEPER_OPS.has(op)) throw new Error(`a keeper answers no '${String(op)}'`);
    return (keeperOps(this.ctx.storage)[op] as (...a: readonly unknown[]) => unknown)(...args);
  }

  /**
   * Wipe this partition, with its issuer's (`AuthServerDO.destroyStorage`). Erasing one person
   * does not come here and keeps the alarm, which is what prunes the claims of their tokens.
   */
  async destroyStorage(): Promise<void> {
    this.#wiped = true;
    await wipe(this.ctx.storage);
  }

  async lockRelease(personId: string, token: string): Promise<void> {
    return this.#locks.release(personId, token);
  }
}
