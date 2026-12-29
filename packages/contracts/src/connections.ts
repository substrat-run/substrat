import { z } from 'zod';
import { instant, scopeId, tenantId } from './ids.js';
import { credentialBinding } from './credential-binding.js';
import type { RecordedConnector } from './dev-recording.js';

/**
 * The integrations hub's connection store (#101, design/connections.md §3).
 *
 * A connection is one tenant's authorization to act against one external
 * provider, held by one vertical. Everything here is METADATA — the credential
 * itself never appears in this file, and never crosses a read path that returns
 * these shapes.
 */

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export const connectionId = z.string().regex(ULID).brand<'ConnectionId'>();
export type ConnectionId = z.infer<typeof connectionId>;

/**
 * Vertical vocabulary, like `scope.vertical`: 'scrive', 'fortnox', 'visma'.
 *
 * At most ONE dot, which marks a vertical-defined provider: `<namespace>.<name>`, both halves
 * plain slugs (`acme.docbox`). First-party slugs never contain a dot, so the two can never collide
 * (docs/architecture/vertical-connectors.md §4).
 */
export const connectionProvider = z
  .string()
  .min(1)
  .max(64)
  .regex(
    /^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)?$/,
    'provider is a lowercase slug, or `<namespace>.<name>` for a namespaced one',
  );

export const connectionStatus = z.enum([
  /** Usable. */
  'active',
  /** The provider's grant lapsed — refresh failed or the window closed. */
  'expired',
  /** Withdrawn deliberately. Terminal; a replacement is a new connection. */
  'revoked',
  /** Last use failed. Still holds a credential, so distinct from `expired`. */
  'error',
]);
export type ConnectionStatus = z.infer<typeof connectionStatus>;

/**
 * A connection as the directory holds it.
 *
 * Keyed on **(tenant, vertical, provider, account)** rather than tenant alone
 * (connections.md §3.1.1): a vertical is a blast-radius boundary (D-30) and
 * verticals are built by different companies (D-33), so one vendor's host code
 * must not reach a credential another vendor connected. It also matches how
 * OAuth issues clients — two vendors acting for one tenant hold two clients.
 * The account leg is `externalAccountRef` (Vercel's "Git namespace" shape): one
 * tenant may hold the SAME provider under several external accounts — two
 * GitHub orgs, say — and each is its own connection. Providers that never set
 * an account ref collapse back to one live connection per (tenant, vertical,
 * provider), the pre-#101-widening behavior.
 */
export const connection = z.object({
  id: connectionId,
  tenantId,
  /** The owning vertical's slug — the deployment allowed to use this. */
  vertical: z.string().min(1),
  provider: connectionProvider,
  /** Human label for a console: 'Nordljus Scrive (prod)'. */
  label: z.string().min(1),
  status: connectionStatus,
  /**
   * The provider's own identifier for the account, when it has one — a Scrive
   * company id, a Fortnox tenant. Opaque, and NOT a credential: it is what makes
   * "which account is this?" answerable without opening the secret.
   */
  externalAccountRef: z.string().nullable(),
  /** Provider scopes/permissions the grant carries, as the provider names them. */
  scopes: z.array(z.string()),
  /** When the grant itself lapses (OAuth refresh-token lifetime), if known. */
  expiresAt: instant.nullable(),
  /** Health (§3.7) — written by the runtime, read by a console. */
  lastOkAt: instant.nullable(),
  lastError: z.string().nullable(),
  lastErrorAt: instant.nullable(),
  createdBy: z.string().min(1),
  createdAt: instant,
  revokedAt: instant.nullable(),
  /**
   * The scope that owns this connection, or `null` for the tenant (#2732). A tenant-owned
   * connection is today's: one live per (tenant, vertical, provider, account), landed by the
   * connector pass. A SCOPE-owned one is made by a scope for itself through the connection relay,
   * so two scopes can connect the same account and each hold its own: the owner is part of the
   * live key, the connector pass never lands it, and only its own scope binds it. Absent reads as
   * `null`, so a row or answer from before the field is the tenant-owned connection it was.
   */
  ownerScopeId: scopeId.nullable().default(null),
  /**
   * The outside connector release this connection runs, by its digest (#2614, outside-connectors.md
   * §3, Q2): set and moved only by `HostAdmin.selectOutsideConnectorRelease`, never by connecting.
   * `null` is a compiled connector's connection, or an outside one that has chosen no release yet.
   * Absent reads as `null`.
   */
  releaseDigest: z.string().regex(/^[0-9a-f]{64}$/).nullable().default(null),
});
export type Connection = z.infer<typeof connection>;

/**
 * #4823 (D-99): the connector-state key a TENANT connection's share list is kept under — the
 * scopes, named one by one, that may bind it through their own on-request landing. The platform's
 * alone: a keyed connector's state is written under `<provider>:<namespace>:<scope>:` and an app's
 * own connector's under `vc:`, so no connector reaches it. Deleted with the connection, as all its
 * state is, so revoking the connection ends every share.
 */
export const CONNECTION_SHARES_KEY = 'platform:shared-scopes';
/** The most scopes one connection may be shared with. */
export const CONNECTION_SHARES_MAX = 200;

export const connectionScopeShare = z
  .object({
    scopeId,
    /** The person who shared it: the connection's holder (`createdBy`). */
    sharedBy: z.string().min(1).max(200),
    sharedAt: instant,
  })
  .strict();
export type ConnectionScopeShare = z.infer<typeof connectionScopeShare>;

/** A connection's share list, as it is stored and as its tenant reads it. */
export const connectionShares = z
  .object({
    connectionId: z.string().min(1),
    scopes: z.array(connectionScopeShare).max(CONNECTION_SHARES_MAX),
  })
  .strict();
export type ConnectionShares = z.infer<typeof connectionShares>;

/**
 * The credential, as the caller supplies it.
 *
 * Deliberately an opaque string map rather than a typed OAuth shape: an API-token
 * provider carries `{ token }`, OAuth2 carries `{ accessToken, refreshToken }`,
 * and mTLS carries something else again. The hub seals the whole map and never
 * interprets it — interpreting it is the connector's job, and a typed union here
 * would make the kernel learn each provider, which is precisely the coupling
 * D-18's triage rule keeps out.
 */
export const connectionSecret = z.record(z.string().min(1), z.string());
export type ConnectionSecret = z.infer<typeof connectionSecret>;

export const createConnectionInput = z.object({
  id: connectionId,
  tenantId,
  vertical: z.string().min(1),
  provider: connectionProvider,
  label: z.string().min(1),
  externalAccountRef: z.string().optional(),
  scopes: z.array(z.string()).default([]),
  expiresAt: instant.optional(),
  secret: connectionSecret,
  /**
   * Who authorized this connection, when that is a tenant principal rather than the
   * effecting platform actor (connections.md §3.5.1). A self-serve connect is a tenant
   * admin's in-scope, permission-checked act; the host effects the sealed write with
   * platform authority, but the connection must record the *principal* who authorized
   * it — not `STAFF`, which would launder the act (the D-31 defect). Omitted ⇒ the
   * caller's `actor`, so existing platform-driven callers are unchanged.
   */
  createdBy: z.string().min(1).optional(),
  /** The owning scope (#2732, {@link connection}). Omitted ⇒ tenant-owned, as before. */
  ownerScopeId: scopeId.optional(),
  /** The host of the address its customer typed in (D-98, #4846), for the audit entry alone: never the address. */
  typedHost: z.string().min(1).optional(),
});
export type CreateConnectionInput = z.input<typeof createConnectionInput>;

export const connectionFilter = z.object({
  tenantId: tenantId.optional(),
  /** Narrow to one connection by its id (#4806): the read a webhook makes, which needs one row and not the tenant's roster. */
  connectionId: connectionId.optional(),
  vertical: z.string().min(1).optional(),
  provider: connectionProvider.optional(),
  /** Narrow to one external account — the multi-namespace provider's selector. */
  externalAccountRef: z.string().optional(),
  /**
   * Narrow by owner (#2732): a scope id is that scope's own connections, `null` the tenant-owned
   * ones. Omitted ⇒ both, so a console still lists every connection a tenant holds.
   */
  ownerScopeId: scopeId.nullable().optional(),
  /**
   * That scope's own connections AND the tenant-owned ones, in one read: what a call made for the scope
   * may use. Never another scope's own. Not with `ownerScopeId`, which it would contradict.
   */
  ownerScopeOrTenant: scopeId.optional(),
  /** Revoked connections are evidence, not roster — excluded unless asked for. */
  includeRevoked: z.boolean().optional(),
});
export type ConnectionFilter = z.infer<typeof connectionFilter>;

/**
 * A connection with its credential opened — what a connector receives, and the
 * only shape in the system that carries plaintext.
 *
 * Never returned by an audited `HostAdmin` read, never logged, never serialized
 * into an event. It exists for the duration of one connector call.
 */
export interface OpenConnection {
  id: ConnectionId;
  tenantId: string;
  vertical: string;
  provider: string;
  secret: ConnectionSecret;
  expiresAt: string | null;
  /**
   * Set when the connection belongs to a named environment whose connector calls are answered from its
   * recordings (D-93 Q4): no request made with this credential may be sent.
   */
  recorded?: RecordedConnector;
}

/**
 * A connect LINK held by the platform (connections.md §3.5.4) — a provider consent round a
 * vertical minted to be mailed: opened days later by someone else (a client company's
 * Fortnox administrator, for a bookkeeping bureau), so it is a row rather than a signature
 * alone. Single-use, revocable, expiring. The signed state names the row; the row decides
 * whether the round still stands.
 *
 * Keyed by its SCOPE as well as its tenant: every read and write names both, and a link of
 * another scope answers exactly as an absent one does. Nothing here is a secret — the
 * credential only exists after a round is consumed, and it lands in the connection store.
 */
export const connectLinkId = z.string().regex(ULID).brand<'ConnectLinkId'>();
export type ConnectLinkId = z.infer<typeof connectLinkId>;

export const connectLinkStatus = z.enum(['outstanding', 'used', 'revoked']);
export type ConnectLinkStatus = z.infer<typeof connectLinkStatus>;

export const connectLink = z.object({
  id: connectLinkId,
  tenantId,
  /** The vertical's scope — where the connection lands, and the link's own key. */
  scopeId,
  /** The vertical the directory had for the scope at mint. Carried for the log. */
  vertical: z.string().min(1),
  provider: connectionProvider,
  /** `used` and `revoked` are terminal, except that a failed store restores `used`. */
  status: connectLinkStatus,
  /** The tenant principal whose in-scope check authorized the mint (§3.5.1). */
  createdBy: z.string().min(1),
  /** The vertical's own opaque reference for what is being connected — echoed, never parsed. */
  subjectRef: z.string().nullable(),
  /** Where the round returns; checked against the scope's hostnames at mint. */
  returnUrl: z.string().nullable(),
  createdAt: instant,
  expiresAt: instant,
  usedAt: instant.nullable(),
  /** What the consent attached (Fortnox: the DatabaseNumber) — recorded at consume. */
  accountRef: z.string().nullable(),
  /** The provider's name for that account (a company name) — recorded at consume. */
  accountLabel: z.string().nullable(),
});
export type ConnectLink = z.infer<typeof connectLink>;

export const mintConnectLinkInput = z.object({
  tenantId,
  scopeId,
  vertical: z.string().min(1),
  provider: connectionProvider,
  createdBy: z.string().min(1),
  subjectRef: z.string().min(1).max(256).optional(),
  returnUrl: z.string().url().optional(),
  /** Decided by the caller (the relay's TTL), not judged by the store. */
  expiresAt: instant,
});
export type MintConnectLinkInput = z.input<typeof mintConnectLinkInput>;

/** Which link — always within one tenant AND one scope. */
export const connectLinkKey = z.object({ tenantId, scopeId, id: connectLinkId });
export type ConnectLinkKey = z.input<typeof connectLinkKey>;

export const connectLinkFilter = z.object({
  tenantId,
  scopeId: scopeId.optional(),
  /** Only these links. An empty list matches nothing; ids outside the tenant/scope are omitted. */
  ids: z.array(connectLinkId).optional(),
  provider: connectionProvider.optional(),
  /** Outstanding AND unexpired only — the links that can still be opened. */
  outstandingOnly: z.boolean().optional(),
});
export type ConnectLinkFilter = z.input<typeof connectLinkFilter>;

export const consumeConnectLinkInput = connectLinkKey.extend({
  /** A link minted for one provider never settles a round for another. */
  provider: connectionProvider,
  accountRef: z.string().max(256).optional(),
  accountLabel: z.string().max(256).optional(),
});
export type ConsumeConnectLinkInput = z.input<typeof consumeConnectLinkInput>;

/**
 * Why a consume was refused, as a value: the callback answers differently for each, and
 * telling them apart by error text is how a wording change becomes a wrong screen.
 * `unknown` covers another scope's or tenant's link too — no oracle for which exist.
 */
export const connectLinkRefusal = z.enum(['unknown', 'used', 'revoked', 'expired']);
export type ConnectLinkRefusal = z.infer<typeof connectLinkRefusal>;

export const connectLinkConsume = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), link: connectLink }),
  z.object({ ok: z.literal(false), reason: connectLinkRefusal }),
]);
export type ConnectLinkConsume = z.infer<typeof connectLinkConsume>;

/**
 * One provider-named fact about a connection — the readable half of a probe or an
 * activity row. A pair, not a typed union, deliberately: the platform must be able to
 * show 'Company: Nordljus AB' or 'BankID to sign: disabled' without learning what
 * either means. The provider decides what is worth saying; the console renders it.
 */
export const connectionFact = z.object({
  label: z.string().min(1).max(80),
  value: z.string().max(400),
});
export type ConnectionFact = z.infer<typeof connectionFact>;

/**
 * What a connection's CONSENT covers, as the provider reports it (#2422) — apart from whether
 * its credential works. A provider whose consent fixes its scopes (Fortnox: a company approves a
 * set once, and widening it takes a new consent round) can hold a credential that mints and reads
 * perfectly well while lacking a scope the platform now asks for. That connection is not refused
 * and not broken; it needs a new consent, and a console says so instead of "Refused".
 *
 * `missing` is what the platform asks for that the grant lacks: non-empty means "needs
 * re-consent". Absent when the provider reports nothing about its scopes, which is "unknown",
 * never "complete".
 */
export const connectionConsent = z.object({
  /** The scopes the provider says the grant carries, as it names them. */
  granted: z.array(z.string().min(1).max(80)).max(64),
  /** What the platform asks for and the grant lacks. Non-empty: the connection needs a new consent round. */
  missing: z.array(z.string().min(1).max(80)).max(64),
  /** When the provider last said so. */
  checkedAt: instant,
});
export type ConnectionConsent = z.infer<typeof connectionConsent>;

/**
 * What a **probe** answers (#605): did this credential just work, and whose account is
 * it? A connection's health (§3.7) is written by whatever call happened last, which
 * means a freshly connected credential has no health at all until the first real
 * dispatch — possibly days later, and possibly a legal document sent to real
 * signatories. A probe is the cheap read that turns "stored" into "verified" on the
 * spot, and it rides the sanctioned `fetch`, so it refreshes health as a side effect.
 *
 * Provider-agnostic on purpose: `control-plane-api` holds no connector and learns no
 * provider's vocabulary. A connector supplies the probe; this is the shape it must
 * answer in.
 */
export const connectionProbe = z.object({
  /** True when the provider accepted the credential. False is a real answer, not an error. */
  ok: z.boolean(),
  /**
   * When `ok` is false: did the PROVIDER refuse the credential (a definite answer — an
   * HTTP 401/403), or could the probe simply not tell (timeout, 5xx, DNS)?
   *
   * The distinction decides whether a caller may act on the failure. A refusal is grounds
   * to reject a connect attempt outright; an unreachable provider is not — rejecting then
   * would make a Scrive outage look like every tenant's credentials going bad, and would
   * block a rotation that needs to happen precisely because things are broken.
   *
   * Defaulted false so an older producer's answer reads as "inconclusive", which is the
   * side that never blocks.
   */
  refused: z.boolean().default(false),
  /**
   * The provider's own identifier for the account the credential acts as — a Scrive
   * company id, a Fortnox tenant. The same value `externalAccountRef` holds, which is
   * what makes a probe able to say "these keys are for a DIFFERENT account than the one
   * this connection was created for".
   */
  accountRef: z.string().max(200).nullable(),
  /** Human label for that account: 'Nordljus AB (drift@nordljus.se)'. */
  accountLabel: z.string().max(200).nullable(),
  /** Anything else worth showing an operator — plan, role, whether a feature is enabled. */
  facts: z.array(connectionFact).max(16).default([]),
  /**
   * The provider's own error message when `ok` is false — 'This feature is disabled'
   * reads differently from 'invalid credentials', and that difference is the whole
   * value of a probe. Never carries credential material: a probe reports what the
   * provider said, never what was sent.
   */
  error: z.string().max(600).nullable(),
  /**
   * What the consent covers (#2422), for a provider that reports it. A shortfall is not a
   * refusal: `refused` stays false, so a connect is never rejected for it, and a console shows
   * "needs re-consent" with the scopes named.
   */
  consent: connectionConsent.optional(),
});
export type ConnectionProbe = z.infer<typeof connectionProbe>;

/**
 * A test message through a connection that sends mail (#2343): from one of its sender
 * addresses to one recipient. Mail cannot be probed without sending, so this is the probe.
 */
export const connectionSendTest = z.object({
  from: z.string().email().max(320),
  to: z.string().email().max(320),
});
export type ConnectionSendTest = z.infer<typeof connectionSendTest>;

/** The addresses a mail connection may send as (#2343): exactly the `from` a send test admits. */
export const connectionSenders = z.object({ senders: z.array(z.string()) });
export type ConnectionSenders = z.infer<typeof connectionSenders>;

/** What came of it: like a probe, a refusal is the provider's answer, in the connector's words. */
export const connectionSendTestResult = z.object({
  ok: z.boolean(),
  /** The provider's numeric status when it refused (403 out of scope, 429 throttled). */
  status: z.number().int().nullable(),
  error: z.string().max(600).nullable(),
});
export type ConnectionSendTestResult = z.infer<typeof connectionSendTestResult>;

/**
 * One thing a connection **did** (#605) — a projection of the connector's own dispatch
 * ledger (`listConnectorState`), which is the only durable record that an outbound call
 * ever happened. The audit log deliberately holds none of this (`openConnection` is
 * unaudited: one row per outbound HTTP call would drown the log that matters), and
 * health keeps exactly one line, last-write-wins.
 *
 * **Projected by the connector, never read raw.** A ledger row is opaque connector
 * bookkeeping and may hold secrets — Scrive's rows carry the callback capability token —
 * so the platform never serves them as-is. The provider maps its own rows into this
 * declared shape, which is how redaction becomes structural rather than remembered.
 */
export const connectionActivityEntry = z.object({
  /** The ledger key — stable, opaque, and the handle a per-row refresh would use. */
  key: z.string().min(1),
  /** What this was: a document title, an invoice number. */
  title: z.string().min(1).max(200),
  /** The provider's own id for the thing, when it has one. */
  reference: z.string().max(200).nullable(),
  /** Provider-named state, already humanized: 'awaiting signatures', 'signed'. */
  status: z.string().min(1).max(80),
  /** When it started, as the connector recorded it. */
  at: instant.nullable(),
  /** The readable detail — parties and what each has done, the frozen hash, and so on. */
  facts: z.array(connectionFact).max(32).default([]),
});
export type ConnectionActivityEntry = z.infer<typeof connectionActivityEntry>;

/**
 * Where a set of activity entries came from (#605). Two genuinely different questions,
 * and a console that answers one while the operator asked the other is worse than one
 * that answers neither:
 *
 * - `ledger` — what THIS platform sent through this connection. Complete for our own
 *   traffic, blind to everything else in the provider account.
 * - `provider` — what the provider currently holds, listed from its own API. Includes
 *   documents nobody here created (someone using Scrive's own UI), and is bounded by
 *   whatever page the connector asked for.
 */
export const connectionActivitySource = z.enum(['ledger', 'provider']);
export type ConnectionActivitySource = z.infer<typeof connectionActivitySource>;

export const connectionActivity = z.object({
  source: connectionActivitySource.default('ledger'),
  entries: z.array(connectionActivityEntry),
  /**
   * True when the entries carry the provider's CURRENT state (a live read happened),
   * false when they are the ledger's own view. The distinction is not cosmetic: the
   * ledger knows what the platform recorded, not what the provider has since done, and
   * a console that blurs the two invents facts.
   */
  live: z.boolean(),
  /**
   * The consent as the connector last recorded it (#2422) — from its last probe or sweep, never
   * a provider read of its own. Absent when the connector records none.
   */
  consent: connectionConsent.optional(),
});
export type ConnectionActivity = z.infer<typeof connectionActivity>;

/**
 * One stored credential field, as a console may see it (#605).
 *
 * The store's rule is that a credential goes in and never comes out: `Connection` cannot
 * carry a secret (contract-tested), and no route returns `connectionSecret`. That rule
 * stands. What it left, though, was a screen where "connected" and "connected with the
 * wrong keys" looked identical, and the only repair offered was to paste all four fields
 * again blind.
 *
 * So this is a deliberate, bounded disclosure with two rules:
 *
 * 1. **Only the connector may produce it.** It knows which of its fields are IDENTIFIERS
 *    (Scrive's `clientId`/`tokenId` — the labels its own UI calls "credentials
 *    identifier") and which are secrets. The platform cannot guess, and must not.
 * 2. **A secret field is never returned whole.** `masked: true` means the value has been
 *    reduced — the shipped rule is a bullet run plus the last four characters, enough to
 *    tell two credentials apart by eye and not enough to use. A short value is masked
 *    entirely rather than mostly revealed.
 */
export const connectionCredentialField = z.object({
  key: z.string().min(1).max(64),
  /** The provider's own name for the field, as its UI writes it. */
  label: z.string().min(1).max(80),
  /** Verbatim when `masked` is false; reduced when true. Never the whole secret. */
  value: z.string().max(200),
  masked: z.boolean(),
});
export type ConnectionCredentialField = z.infer<typeof connectionCredentialField>;

export const connectionCredential = z.object({ fields: z.array(connectionCredentialField).max(16) });
export type ConnectionCredential = z.infer<typeof connectionCredential>;

/**
 * D-81 (#3640): where a connection's credential may be sent — per secret field, the hosts (and
 * methods and path prefixes) its connector declares — and whether this environment refuses a
 * request elsewhere or only logs it. Nothing here is secret: it is the connector's declaration,
 * read for this connection (a WooCommerce or Shopify binding names the connection's own store).
 */
export const connectionCredentialHosts = z.object({
  /** `true`: a request carrying a value elsewhere is refused. `false`: it is sent, and logged (`credential-binding`). */
  enforced: z.boolean(),
  /** Each bound field. `hosts: []` is a value sent nowhere (a key that signs locally). */
  fields: z.array(credentialBinding.extend({ field: z.string().min(1).max(64) })).max(16),
  /**
   * Secret fields that name no host: a vertical-defined connector's version pushed before D-81.
   * Not watched, so a value of one may go anywhere the version's `outbound` admits.
   */
  unbound: z.array(z.string().min(1).max(64)).max(16),
});
export type ConnectionCredentialHosts = z.infer<typeof connectionCredentialHosts>;

/**
 * D-81 (#3640): a running version whose vertical-defined connectors hold a secret field with no
 * `sentTo`, pushed before a push refused one. It keeps running, and nothing is refused for it; this
 * names it, so its owner can be asked to push again.
 */
export const unboundConnectorVersion = z.object({
  vertical: z.string().min(1),
  versionId: z.string().min(1),
  /** Where it runs: `serving`, `serving (earlier major)`, or a channel's name. */
  runs: z.array(z.string().min(1)).max(32),
  /** Each connector with a secret field that names no host, and those fields. */
  connectors: z.array(z.object({ provider: z.string().min(1), fields: z.array(z.string().min(1).max(64)).max(32) })).max(32),
  /** Set when the version's stored connectors cannot be read; `connectors` is then empty. */
  unreadable: z.string().optional(),
});
export type UnboundConnectorVersion = z.infer<typeof unboundConnectorVersion>;

/**
 * The PUBLIC certificate a connection authenticates with, for a provider where the platform
 * generates the keypair and the tenant registers the certificate on its side (#2100,
 * Microsoft 365). Nothing here is secret: the private key stays sealed with the credential,
 * and this is what the tenant downloads and uploads to the provider.
 */
const certificateView = z.object({
  /** The certificate, PEM. */
  pem: z.string().min(1).max(8192),
  /** The thumbprint as the provider's own console shows it, so the two can be compared. */
  thumbprint: z.string().min(1).max(128),
  /** When the certificate stops working — for the certificate in use, the connection's `expiresAt`. */
  notAfter: instant,
});

export const connectionCertificate = certificateView.extend({
  /**
   * The successor being rotated in, when there is one: generated beside the certificate above,
   * which keeps signing until the tenant has uploaded this one. Absent when no rotation is under
   * way, and on a plane that predates rotation. The fields above always describe the certificate
   * in use, so a consumer that ignores this one still shows the truth, only not the next step.
   */
  next: certificateView.optional(),
  /**
   * #3281: the certificate in use is one the OWNER generated and supplied, not one the platform
   * did. The platform does not renew it, so a consumer warns of its end rather than promising a
   * rotation. Absent means generated, and on a plane that predates the choice.
   */
  supplied: z.boolean().optional(),
});
export type ConnectionCertificate = z.infer<typeof connectionCertificate>;

/**
 * A cell sealed to a recipient's public key (#687) — the shape a
 * `SealedSecret` takes when it travels as DATA rather than as a kernel type.
 *
 * Structurally identical to the kernel's `SealedSecret`, and declared here for
 * the reason every other travelling shape is: an engine and a connector both
 * have to parse it at their own boundary ("parse, don't trust"), and neither may
 * depend on the other. `ciphertext` is opaque to everything but the holder of
 * the named private half — the console, the timeline and every future consumer
 * of a payload carrying one read it as bytes and nothing more.
 *
 * `keyId` is not decoration: a cell that cannot name its key can only ever have
 * one key, and rotating retroactively becomes impossible the day a second exists
 * (signature-contact-carrier.md D-4).
 */
export const sealedCell = z.object({
  keyId: z.string().min(1),
  ciphertext: z.string().min(1),
});
export type SealedCell = z.infer<typeof sealedCell>;

/**
 * A connection's PUBLIC sealing key as it travels into a deployment (#687) —
 * delivered with provision/reconcile exactly as entitlements (#310), identity
 * links (#406) and connection grants (#592) are, and projected into the scope so
 * module code can seal a value TO the connector before emitting it.
 *
 * **The private half is never here and can never be.** Projecting a secret key
 * into a scope is precisely the failure kernel-design §13.1 names — a key
 * restored by the same dump that restores its ciphertext reverses every erasure
 * the restore rolled past. §2 of the carrier design closes that door; it says
 * nothing about a public key, and that gap is the whole mechanism. Projecting
 * this leaks nothing: it lets a scope WRITE to the connector, never read.
 *
 * Keyed by `provider` as well as `connectionId` because that is what module code
 * knows. An engine emitting `method: 'scrive'` has no connection id and must not
 * acquire one — connection identity is the host's business.
 */
export const projectedConnectionKey = z.object({
  connectionId: z.string().min(1),
  provider: z.string().min(1),
  keyId: z.string().min(1),
  /** SEC1 uncompressed P-256 point, base64. Public by construction. */
  publicKey: z.string().min(1),
});
export type ProjectedConnectionKey = z.infer<typeof projectedConnectionKey>;
