/**
 * The dashboard's declared HTTP surface (#2170) — one entry per route, and every path
 * relative to the TEAM it is about.
 *
 * `worker.ts` mounts this under `/api/teams/:teamId` (`mountRoutes`), so a request names
 * its team in its own URL instead of inheriting it from the `sb_team` cookie. The cookie
 * is shared by every tab on the origin, so a team read from it was the team the LAST tab
 * switched to: a tab still showing team A read — and wrote — team B. A path cannot be
 * shared that way.
 *
 * From this one object come the route table and its input/output parsing (`mountRoutes`),
 * the handler map's type (`satisfies RouteImpl<typeof dashboardRoutes, …>` in `worker.ts`)
 * and the browser client (`web/src/lib/api.generated.ts`, `pnpm lint:client`). Routes move
 * here area by area; until an area has moved, its routes are still the hand-written,
 * cookie-scoped ones in `worker.ts`.
 *
 * These are ROUTES, not operations: their handlers call the control plane, which module
 * code may not. When one becomes a model operation (#1185), its entry keeps its path and
 * schemas and only its implementation moves.
 */
import {
  adminLogEntry,
  bindAcknowledgement,
  channelHistoryEntry,
  channelName,
  connectionActivity,
  connectionCredentialField,
  connectionProbe,
  connectionSendTestResult,
  causeChain,
  deadLetter,
  brokerDeadLettersPage,
  brokerDeadLetter,
  brokerDeadLetterActionAnswer,
  BROKER_DEAD_LETTERS_MAX,
  brokerQueuePage,
  brokerQueuedDelivery,
  brokerQueueMoveAnswer,
  brokerReceiverQueue,
  BROKER_QUEUE_MAX,
  connectorPersonWait,
  connectorStateNotice,
  defineRoutes,
  subjectAccessBody,
  dnsRecord,
  edgeHealth,
  edgeHealthReport,
  envVarSpec,
  eventDelivery,
  eventFacetResult,
  historyEntry,
  lakeEventsPage,
  traceAwaiting,
  traceHop,
  traceIdSchema,
  traceView,
  supportGrantEntry,
  SUPPORT_GRANT_MAX_DAYS,
  LIST_PAGE_MAX,
  MAIL_IN_MAX_ALLOWLIST,
  mailInAddress,
  mailInAllowEntry,
  mailInStanding,
  opsFailureEntry,
  FINDINGS_LIMIT_MAX,
  findingEntry,
  findingEvidence,
  findingKind,
  findingLikelyCause,
  findingRuleEntry,
  findingRuleInput,
  findingStatus,
  findingStatusInput,
  memberInviteInput,
  memberInviteLink,
  memberRemoval,
  memberRoleInput,
  ownerClaimLink,
  ownerSeat,
  permissionRegistry,
  permissionDenial,
  peerGrantsStatusEntry,
  peerSwitchResult,
  teamLakeEventsInput,
  previewAuth,
  PREVIEW_MODES,
  REBIND_REVIEW_REASONS,
  scopeDump,
  scopeDumpJson,
  scopeQueryResult,
  scopeTable,
  scopeTablePage,
  scopeMemberInvite,
  scopeMembers,
  promotionAcknowledgement,
  importCursorMoved,
  versionOrigin,
  verticalSlug,
  verticalTraceSamplingReading,
  z,
  teamBuild,
  egressPolicyView,
  egressTenantPolicySchema,
} from '@substrat-run/contracts';
import { LOGS_INCOMPLETE_HEADER } from '@substrat-run/control-plane-api/browser';
import { appAuthChoiceBody } from './app-auth-body.js';
import { logOutputDrift } from './output-drift.js';
import { CONNECT_LINK_MAX_TTL_MS, appEvent, appRow, explanationProvenance, installStep, memberRow } from './rows.js';
import { ASK_TURN_MAX, ASK_TURNS_MAX } from '@substrat-run/contracts/assistant-turn';

// The rows the module shares, declared where module code may import them (`rows.ts`); the
// browser client's schemas are read off this file's exports, so they stay exported here.
export { appEvent, appRow, installStep, memberRow };

/** The shared page query: the platform's `limit`/`cursor` (default 20, `LIST_PAGE_MAX`), cursor opaque. */
const pageInput = {
  limit: z.number().int().min(1).max(LIST_PAGE_MAX).optional(),
  cursor: z.string().min(1).optional(),
};

/** `{ entries, nextCursor }` — null once the keyset walk is over (contracts `pagination.ts`). */
const pageOutput = <T extends z.ZodTypeAny>(entry: T) =>
  z.object({ entries: z.array(entry), nextCursor: z.string().nullable() });

const integrationConnection = z.object({
  id: z.string(),
  label: z.string(),
  status: z.string(),
  externalAccountRef: z.string().nullable(),
  // #3201: the app whose own connection this is; null for the team's.
  ownerScopeId: z.string().nullable(),
  expiresAt: z.string().nullable(),
  lastOkAt: z.string().nullable(),
  lastError: z.string().nullable(),
  lastErrorAt: z.string().nullable(),
  createdAt: z.string(),
  /** Its sweep has had no success for a day while attempted; null or absent when it has. */
  failing: z.object({
    since: z.string(), attempts: z.number(), lastSuccessAt: z.string().nullable(), reason: z.string().nullable(),
  }).nullable().optional(),
  /**
   * #4806: the provider ended the grant of a connection made in the platform's consent round for an app's own
   * connector, so it needs a new round for the same account, from the app. Decided here, from the reason the
   * refresh records, so the screen matches no text of its own.
   */
  lapsed: z.boolean(),
  /** What it waits for a person to do at the provider, and since when; null when it waits for nobody. */
  waitsFor: z.object({ code: connectorPersonWait, since: z.string() }).nullable(),
  /** Its app connector's state is at 80 percent or more of a limit: which limit, how full, and whose state; null when none is. */
  stateUsage: connectorStateNotice.nullable(),
});
/**
 * D-99: the scopes one of the team's connections is shared with, as the Integrations page shows them. `canShare`
 * is true for the person who connected it alone, and only then are `candidates` (the team's apps that could be
 * added) filled: nobody else is offered an add, and nobody is told who the holder is.
 */
const connectionShareView = z.object({
  shares: z.array(z.object({ scopeId: z.string(), name: z.string(), sharedAt: z.string() })),
  candidates: z.array(z.object({ scopeId: z.string(), name: z.string() })),
  canShare: z.boolean(),
});
/** A consent-round connect link as the panel shows it; the signed URL only ever rides the mint answer. */
const appConnectLink = z.object({
  id: z.string(),
  provider: z.string(),
  appScopeId: z.string(),
  // outstanding · used · revoked; the plane owns the status of an app-minted link.
  status: z.string(),
  createdBy: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
});
/** A provider as its connect form renders it (`providerForm` in the worker). */
const integrationProviderForm = z.object({
  provider: z.string(), name: z.string(), description: z.string(), monogram: z.string(),
  fields: z.array(z.object({
    key: z.string(), label: z.string(), secret: z.boolean(), placeholder: z.string().optional(),
    optional: z.boolean().optional(), toggle: z.boolean().optional(),
    // #3281: a choice, a field shown only for some of its values, and a field read from a file.
    choices: z.array(z.object({
      value: z.string(), label: z.string(), hint: z.string().optional(), heldWhen: z.array(z.string()).optional(),
    })).optional(),
    showWhen: z.object({ field: z.string(), values: z.array(z.string()) }).optional(),
    requiredWhen: z.array(z.string()).optional(),
    input: z.literal('date').optional(),
    file: z.object({ accept: z.string() }).optional(),
  })),
  connectFlow: z.literal('redirect').nullable(), multiAccount: z.boolean(), sendsMail: z.boolean(),
  // #3221: the provider takes payments, so each app pays through one connection the team chooses.
  takesPayments: z.boolean(),
});
/**
 * #4315: the connections an app makes from inside itself, one per scope, as its Integrations tab lists
 * them: read only, with no action on any of them. `details` says whether the caller may manage
 * integrations; only then does a row carry its account and folder.
 */
const integrationPerSpace = z.object({
  /** The connector declares `connect: 'app-scope'`, so the list stands in for the card's Connect; else it comes under the card. */
  declared: z.boolean(),
  details: z.boolean(),
  rows: z.array(z.object({
    scopeId: z.string(),
    scopeName: z.string(),
    // The plane's folder mode, so it stays a string; null where none was read.
    // These and the rest only with `details`: a caller who may not manage integrations gets the name alone.
    mode: z.string().nullable().optional(),
    state: z.enum(['usable', 'reconnect-to-upload', 'not-usable']).optional(),
    account: z.string().nullable().optional(),
    folder: z.string().nullable().optional(),
  })),
  /** Rows past the ones listed, which the tab counts and does not name. */
  more: z.number().int().min(0),
  /** Scopes holding one that are no longer active: counted, never named. */
  archived: z.number().int().min(0).optional(),
});
// The plane owns a sweep's outcome, so it stays a string.
const integrationSweepRun = z.object({
  id: z.string(), outcome: z.string(), at: z.string(), error: z.string().nullable(), elapsedMs: z.number().nullable(),
});
/** An identity link as either directory holds it; loose, since the shared one is the plane's. */
const mirroredIdentityLink = z.object({
  provider: z.string(), externalId: z.string(), principal: z.string(), tenantId: z.string(), scopeId: z.string().optional(),
});
const integrationProbeBody = connectionProbe.extend({ refused: z.boolean().optional() });
const integrationProbe = integrationProbeBody.extend({ connection: integrationConnection.optional() });
const integrationActivity = connectionActivity.extend({
  source: z.string(),
  grants: z.array(z.string()),
  credential: z.array(connectionCredentialField),
  certificate: z.object({
    pem: z.string(), thumbprint: z.string(), notAfter: z.string(),
    next: z.object({ pem: z.string(), thumbprint: z.string(), notAfter: z.string() }).optional(),
    /** #3281: the certificate in use is the owner's own; the platform does not renew it. */
    supplied: z.boolean().optional(),
  }).nullable(),
  /** #2343: the addresses a send test may go from; empty for a provider that sends no mail. */
  mailSenders: z.array(z.string()),
  connection: integrationConnection,
  /**
   * #4315 (§11 Q3, Q4): the bound folder's mode, for a connection whose storage takes uploads, where
   * the platform has uploads on. Null or absent otherwise, and the page offers no choice.
   * `conditionalCreate: false` is a server that cannot refuse an overwrite by itself.
   */
  // The mode is the plane's vocabulary, so a string here (#2401, VERSION SKEW).
  uploads: z.object({
    mode: z.string(), conditionalCreate: z.boolean(), folder: z.string(),
    // D-99: a connection shared with the app is widened by its holder alone.
    holderOnly: z.boolean(), mayAllowUploads: z.boolean(), setAt: z.string().nullable(),
  }).nullable().optional(),
  sweepRuns: z.array(integrationSweepRun),
  intents: z.array(z.object({
    id: z.string(), status: z.string(), attempts: z.number(), lastError: z.string().nullable(),
    failure: z.object({ origin: z.string(), code: z.string().nullable(), permission: z.string().nullable() }).nullable(),
    requestedAt: z.string(), settledAt: z.string().nullable(), eventType: z.string(),
  })),
  unreadableIntents: z.array(z.object({
    id: z.string().nullable(), status: z.string().nullable(), requestedAt: z.string().nullable(), decodeError: z.string(),
  })),
});

const declaredPeerCall = z.discriminatedUnion('state', [
  z.object({ state: z.literal('not-installed'), vertical: z.string() }),
  z.object({ state: z.literal('ambiguous'), vertical: z.string(), count: z.number() }),
  z.object({ state: z.literal('bound-unavailable'), vertical: z.string() }),
  z.object({ state: z.literal('not-declared'), vertical: z.string() }),
  z.object({ state: z.literal('allowed'), vertical: z.string(), scopeId: z.string() }),
  z.object({ state: z.literal('switched-off'), vertical: z.string(), scopeId: z.string(), switchedOff: peerGrantsStatusEntry.shape.switchedOff }),
  z.object({ state: z.literal('no-grant'), vertical: z.string(), scopeId: z.string() }),
  z.object({ state: z.literal('unreadable'), vertical: z.string(), scopeId: z.string(), message: z.string() }),
]);
const edgeHealthOut = edgeHealth.extend({
  state: z.string(),
  lastProblem: edgeHealth.shape.lastProblem.unwrap().extend({ outcome: z.string() }).nullable(),
});

/*
 * VERSION SKEW (#2170, #2401). The control plane ships separately from the dashboard, so a plane
 * newer than this dashboard can answer a value this dashboard's contracts do not know. A route
 * parses its output on the way out, and a parse that fails is an error the caller sees — for a
 * WRITE, after the write happened (a domain bound, a preview created, a finding resolved, reported
 * as a failure). So the schemas below for values the PLANE decides are forward-compatible:
 *
 * - an enum the plane owns is a `string` here, its known values documented, and reaches the page
 *   as the plane said it (`hostnameStatusOut`, `adminLogRow`, `findingRow`, `previewAuthOut`);
 * - a block the dashboard only forwards to a human who must read it, and whose absence already
 *   means "cannot show you this" (a registry, a migration diff, a version's origin, a finding's
 *   evidence and likely cause), falls back to `null` on a value it cannot parse. For the promote review that is the
 *   safe direction: the dialog treats `null` as "cannot diff, ask for an acknowledgement", never
 *   as "no change";
 * - a block whose absence would mean "nothing to worry about" (`exportBreaks`: whom the promotion
 *   breaks) is never nulled; it is declared loosely (plain strings, no enums or id formats) so it
 *   always reaches the dialog as the plane named it.
 *
 * `test/route-output-vocabulary.test.ts` holds every output to the first point: each enum or
 * literal left in one must be the dashboard's own, listed there with why.
 */

/**
 * A plane-owned block that reads as `null` ("cannot show") when this dashboard cannot parse it,
 * and says so in the log (`dashboard.output-drift`, the field and the issue paths only).
 */
const orNull = <T extends z.ZodType>(schema: T, field: string) =>
  schema.nullable().catch((ctx) => {
    // `z.toJSONSchema` asks for the fallback with no context, to document it as the default
    // (`openapi.json`, via `api.ts`); only a real parse has drift to report.
    if (ctx) logOutputDrift(field, ctx.error.issues);
    return null;
  });

/** Where a hostname's issuance stands. The plane owns the set (known: pending, verifying, active, failed — contracts `hostnameStatus`). */
const hostnameStatusOut = z.string();

/** A DNS record to publish (contracts `dnsRecord`). Its `type` is the plane's (known: hostname, txt). */
const dnsRecordOut = dnsRecord.extend({ type: z.string() });

/**
 * One admin-log row (contracts `adminLogEntry`). The plane owns `action` (known: contracts
 * `adminAction`) and an audited change's `outcome` (known: pending, applied, refused, failed,
 * unknown, conflicting); an action this dashboard does not know is listed as the plane named it.
 */
export const adminLogRow = adminLogEntry.extend({
  action: z.string(),
  audited: adminLogEntry.shape.audited.unwrap().extend({ outcome: z.string() }).optional(),
});

/**
 * One page of the admin log. `notRead` (K-70): the rows before `before` could not be read for this page, so the list
 * is whole only from `before` on. Why is the platform's own reason, never answered here.
 */
const adminLogPageOutput = pageOutput(adminLogRow).extend({
  notRead: z.object({ before: z.string() }).optional(),
});

/**
 * One finding (contracts `findingEntry`). The plane owns `kind` (known: invariant, drift,
 * recurring), `status` (known: open, acked, resolved, suppressed), `severity` (known: info,
 * warning, critical), `resolution` (known: verdict, stale), each of `codes` (known: contracts
 * `errorCode`) and a likely cause's `kind` (known: deploy). `evidence` (where the occurrences are
 * read) and `likelyCause` are only shown to a person: one this dashboard cannot read is `null`.
 */
export const findingRow = findingEntry.extend({
  kind: z.string(),
  status: z.string(),
  severity: z.string(),
  resolution: z.string().nullable(),
  codes: z.array(z.string()),
  evidence: orNull(findingEvidence, 'findings.evidence'),
  likelyCause: orNull(findingLikelyCause.extend({ kind: z.string() }), 'findings.likelyCause'),
});

/**
 * What a page reads beside AI-written text (#1749): whether the deployment offers it at all, the
 * newest text filed for the subject, and the day's budget. `current` is false when the facts the
 * text was written from have moved since (a new occurrence, a moved count), and the page then
 * shows it as written against older data, beside a rewrite. Nothing here calls a model; only
 * the POST does, so a page load costs nothing.
 *
 * `reason` is why it is not offered: `off` (the deployment has not turned it on) or
 * `not-configured` (turned on, and the model it names cannot run here).
 */
export const explanationView = z.object({
  available: z.boolean(),
  reason: z.string().nullable(),
  /** Who runs the model and what is sent there: the disclosure shown beside the button. */
  disclosure: z.object({ vendor: z.string(), location: z.string(), sent: z.string() }).nullable(),
  explanation: z
    .object({ text: z.string(), provenance: explanationProvenance, writtenAt: z.string(), current: z.boolean() })
    .nullable(),
  budget: z
    .object({
      person: z.object({ used: z.number().int().nonnegative(), limit: z.number().int().positive() }),
      team: z.object({ used: z.number().int().nonnegative(), limit: z.number().int().positive() }),
    })
    .nullable(),
});

/**
 * One question to the assistant (#2283): the conversation so far, oldest first, ending with the
 * person's question. The browser holds it until threads are recorded; the bounds are the
 * route's, so a long chat is cut by the page, not refused mid-sentence.
 */
const askInput = z.object({
  messages: z
    .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().min(1).max(ASK_TURN_MAX) }))
    .min(1)
    .max(ASK_TURNS_MAX)
    .refine((m) => m[m.length - 1]!.role === 'user', { message: 'the last turn is the question' }),
});

/**
 * Which finding: its id, plus the status and kind the page last saw it under. The plane lists
 * findings and does not get one, so these narrow the walk to the tab it is in; they are hints,
 * and a finding that moved tab is still found.
 */
const findingExplanationInput = z.object({ id: z.string().min(1), status: z.string().max(32).optional(), kind: z.string().max(32).optional() });

/** The process map a note is about: the app's scope, the lifecycle and the period, as the map reads them. */
const processNoteInput = z.object({
  scopeId: z.string().min(1),
  entity: z.string().min(1).max(128),
  period: z.enum(['24h', '7d', '30d']),
});

/** A GitHub repo as `owner/name`. */
const githubRepo = z.string().regex(/^[^/\s]+\/[^/\s]+$/, 'repo is owner/name');
/** Which PRs of a repo preview (`PreviewMode` in contracts' ci.ts). */
const previewMode = z.enum(PREVIEW_MODES);
/** The team owner's consent to building on push (D-66): the branch, who gave it, and when. */
const pushBuildConsent = z.object({ branch: z.string(), by: z.string(), at: z.string() });

/** A suppress rule (contracts `findingRuleEntry`). Its `kind` and `code` are the plane's, as on a finding. */
export const findingRuleRow = findingRuleEntry.extend({ kind: z.string().nullable(), code: z.string().nullable() });

/**
 * A suppress rule's body (contracts `findingRuleInput`). Its `kind` and `code` are copied from a
 * finding the plane answered and go back to the plane, which owns both sets and validates them: a
 * closed set here refused a rule for a kind the plane knows before the plane was asked. That a rule
 * narrows something stays this route's own check. Inputs the page builds from its own vocabulary
 * (a tab's status filter, a verdict) stay closed.
 */
const findingRuleIn = z
  .object({ ...findingRuleInput.shape, kind: z.string().min(1).optional(), code: z.string().min(1).optional() })
  .refine((r) => r.kind !== undefined || r.operation !== undefined || r.code !== undefined || r.subject !== undefined, {
    message: 'a suppress rule names at least one of kind, operation, code or subject',
  });

/** An install's contract choice, as the control plane's contract-bindings route takes it. */
const contractChoice = z
  .object({
    host: z.string().min(1).optional(),
    uses: z.record(z.string(), z.string().min(1)).optional(),
    /** D-89: the other installs' optional uses the form showed (`contractChoices.hostUses`), which the install binds. */
    hostUses: z.array(z.object({ scopeId: z.string().min(1), contract: z.string().min(1) }).strict()).max(50).optional(),
  })
  .strict();

/** What the install form posts. */
export const installAppInput = z.object({
  verticalSlug,
  name: z.string().min(1),
  /** The Identity section's choice (vertical-auth-detach.md §2.4). Absent ⇒ builtin. */
  auth: appAuthChoiceBody.optional(),
  /**
   * The install form's config values (#426), keyed by env-spec key. The handler narrows
   * them to the vertical's DECLARED spec (the manifest is the allow-list, exactly as
   * `resolveScopedEnvSpec` reads) — an undeclared key is dropped, not delivered.
   */
  config: z.record(z.string(), z.string()).optional(),
  /**
   * K-63: the install of the app this one takes its people from, when the team has several
   * (`dashboard/people-master-choices` lists them). Absent ⇒ bound only when there is exactly one.
   */
  peopleMaster: z.string().min(1).optional(),
  /**
   * The app's contract choice (app-contracts §6): a plugin's host, or the install each of an app's uses
   * binds to, where several of the team's installs fit. Absent ⇒ bound only where one fits; an install
   * the binding would refuse is refused before anything is made.
   */
  contracts: contractChoice.optional(),
});

/**
 * K-63: where a new install of an app would take its people from. `master` is the app the version an
 * install binds names as its `people.master` (null when it names none, or when that cannot be read),
 * and `candidates` the team's live installs of it, any one of which the install may be bound to.
 */
export const peopleMasterChoices = z.object({
  master: z.string().nullable(),
  candidates: z.array(z.object({ scopeId: z.string(), name: z.string() })),
});

/**
 * App-contracts §5 guard 2: what a new install of an app would bind its contract uses to, for the
 * install form to ask. `hosts` are a plugin's possible hosts, `uses` an app's uses with the installs
 * whose offer fits each, and `refusal` why the install would be refused whatever is chosen (no
 * install offers a use, a plugin with no one host), or null. An app that uses no contract answers
 * `plugin: false` and nothing to choose. An `optional` use (D-89) owes no choice: left unchosen, the
 * install leaves it unbound.
 */
export const contractChoices = z.object({
  plugin: z.boolean(),
  hosts: z.array(z.object({ scopeId: z.string(), name: z.string() })),
  uses: z.array(z.object({ contract: z.string(), optional: z.boolean().optional(), candidates: z.array(z.object({ scopeId: z.string(), name: z.string() })) })),
  refusal: z.string().nullable(),
  /**
   * D-89 (owner decision 2026-12-17): the other installs' optional uses this install would be bound for,
   * the one install that fits each. Shown with how each calls (`as`, `personalData`); the install binds them.
   */
  hostUses: z.array(
    z.object({ scopeId: z.string(), name: z.string(), contract: z.string(), as: z.string().optional(), personalData: z.boolean().optional() }),
  ),
});

/** A platform address an archived app keeps for its team. */
export const keptDomainRow = z.object({
  hostname: z.string(),
  /** The app's name. */
  app: z.string(),
  archivedAt: z.string().nullable(),
});

/** One custom domain, as the team's Domains view lists it. */
export const domainRow = z.object({
  hostname: z.string(),
  appScopeId: z.string(),
  /** The app (vertical install) this domain fronts. */
  app: z.string(),
  surface: z.string(),
  status: hostnameStatusOut,
  statusNote: z.string().nullable(),
  /** Canonical for its (scope, surface) — the "primary" tag. */
  primary: z.boolean(),
  createdAt: z.string(),
  /** DNS records to publish while it is not yet active. */
  validationRecords: z.array(dnsRecordOut),
});

/** What binding or re-polling a custom domain answers: where issuance stands and what to publish. */
const domainBinding = z.object({
  hostname: z.string(),
  status: hostnameStatusOut,
  statusNote: z.string().nullable().optional(),
  validationRecords: z.array(dnsRecordOut).optional(),
});

/** One hostname bound to an app's scope (an app's Domains tab). */
export const appHostnameRow = z.object({
  hostname: z.string(),
  surface: z.string(),
  status: hostnameStatusOut,
  /** Why a row is `failed` (or mid-flight detail) — rendered under the status pill. */
  statusNote: z.string().nullable(),
  canonical: z.boolean(),
  createdAt: z.string().nullable(),
  /** DNS records to publish for a custom domain; empty for a platform mint. */
  validationRecords: z.array(dnsRecordOut),
});

/**
 * One environment of an app, as the app page's environment switcher lists it (D-83, #3648).
 * Production is the install the page is about: its `scopeId` is the app's own scope, and its
 * version and hostname are read where they always were (the Deployments tab, the header). A named
 * environment's `scopeId` is its preview's, the scope its views read through, or null while it
 * has none (between a refresh's reap and the new preview).
 */
export const appEnvironmentRow = z.object({
  name: z.string(),
  production: z.boolean(),
  scopeId: z.string().nullable(),
  /** The version a named environment's scope runs; null for production. */
  versionId: z.string().nullable(),
  hostname: z.string().nullable(),
  url: z.string().nullable(),
  /** What a named environment may cause outside: `none`, `own-connections` or `recorded-connections`; null for production, which causes everything. */
  effects: z.string().nullable(),
  /** Whether a named environment serves from a script of its own (`substrat environment serve`). */
  ownScript: z.boolean(),
  /**
   * A named environment's own values for declared, non-secret settings (#3530), by key: delivered over
   * what production carries onto it. Empty for production, and for an environment that holds none.
   */
  settings: z.record(z.string(), z.string()),
  /** The declared keys of the secrets a named environment holds of its own: names only, a value is never read back. */
  secrets: z.array(z.string()),
  createdAt: z.string().nullable(),
});

/** A role a member can be invited at — the owner is the un-invitable first member. */
export const inviteRole = z.enum(['admin', 'member', 'viewer']);

/** What sending (or re-sending) an invite answers: the shareable link, and whether the email was accepted for delivery. */
const sentInvite = z.object({ invitationId: z.string(), acceptUrl: z.string(), emailDelivered: z.boolean() });

/** A surface the app's vertical declares it serves — the Domains tab's picker. */
const declaredSurface = z.object({ name: z.string(), label: z.string() });

/** A preview's login status. The plane owns the set (known: wired, unregistered, ambiguous, unknown, superseded, not-applicable); a newer one reaches the panel as the plane said it. */
const previewAuthOut = previewAuth.extend({ status: z.string() });

/** One version of a pushed vertical, as the Deployments view lists it (newest first within a deployment). */
export const deploymentVersion = z.object({
  id: z.string(),
  version: z.string(),
  /** `pending` | `admitted` | `rejected` — kept a string, as the registry may add states. */
  admission: z.string(),
  admissionNote: z.string().nullable(),
  deploymentRef: z.string().nullable(),
  /** Updating TO this version crosses a migration boundary (#286). */
  schemaChange: z.boolean(),
  /** Where the push came from; null for a push from before origin tracking. */
  // A push origin this dashboard cannot read is shown as an unknown one, not a failed list.
  origin: orNull(versionOrigin, 'deployments.versions.origin'),
  /** #3374 (c): when the platform stops serving this version (K-58 step 7); null when no date is set. */
  retiresAt: z.string().nullable(),
  createdAt: z.string(),
});

// The plane may ship a newer env `kind` than this dashboard knows. Widen only the read
// shape; envVarSpec still validates declarations (including previewCarry rules).
const envSpecRow = z.object({ ...envVarSpec.shape, required: z.boolean(), secret: z.boolean(), kind: z.string().optional() });

/**
 * One vertical the New-app page offers this team: published ones plus the team's own. `owned`
 * groups it under "Your verticals", `listed` under "Marketplace"; `installable` is false until a
 * pushed vertical has a version promoted to prod.
 */
/**
 * One model a `kind: 'model'` environment setting may hold (#1054): the platform's priced catalog,
 * with its list-price tiers. The Environment tab and the install form draw the same picker from it.
 */
export const modelCatalogOption = z.object({
  id: z.string(), label: z.string(), status: z.enum(['active', 'deprecated']),
  servedBy: z.string(), tiers: z.array(z.object({
    upToInputTokens: z.number().int().nullable(),
    inputPer1M: z.string(), outputPer1M: z.string(),
    cacheReadPer1M: z.string().nullable(), cacheWritePer1M: z.string().nullable(),
  })),
});

export const catalogRow = z.object({
  slug: z.string(),
  name: z.string(),
  owned: z.boolean(),
  listed: z.boolean(),
  source: z.string(),
  installable: z.boolean(),
  envSpec: z.array(envSpecRow).optional(),
  provides: z.array(z.string()).optional(),
  requires: z.array(z.string()).optional(),
  /** D-84: the newest push declared a plugin; it is listed only where an install offers its contracts. */
  plugin: z.boolean().optional(),
});

/** A vertical this team pushed: its versions and where the `prod` channel points. */
const deploymentBase = z.object({
  /** The full registry id, e.g. `acme-co/helpdesk` — what the routes below take. */
  slug: z.string(),
  displaySlug: z.string(),
  name: z.string(),
  source: z.string(),
  /** Published to the marketplace, which makes prod a staff decision. */
  listed: z.boolean(),
  versions: z.array(deploymentVersion),
  /** `servingVersionId` is what prod's serving script actually runs (#321); it trails `versionId` after a failed serve. */
  channels: z.array(z.object({ channel: z.string(), versionId: z.string(), servingVersionId: z.string().nullish() })),
});

export const deploymentRow = deploymentBase.extend({
  // The plane may ship another repository kind before the dashboard (#2401).
  repository: z.object({
    state: z.string(), kind: z.string(), projectId: z.string().optional(), branch: z.string().optional(),
    owner: z.string().optional(), repo: z.string().optional(), directory: z.string().optional(),
  }),
  versionsTotal: z.number().int().nonnegative(),
  gitRepo: z.string().nullable(),
});

/** The binding an acknowledgement carries to the review it answers (#2333): the base version and the digest read with it. */
export const reviewBinding = promotionAcknowledgement.shape.review.unwrap();

/**
 * The same binding as the plane answers it. `reviewBinding` is strict, as an INPUT should be (a
 * field the host does not know is refused, not dropped); on the way OUT a field a newer plane
 * adds must not fail the review, and the acknowledgement only ever carries `base` and `digest`.
 */
const reviewBindingOut = z.object({ base: z.string().min(1).nullable(), digest: z.string().regex(/^[0-9a-f]{64}$/) });

/** One migration as a review shows it; `sql` is null once the answer's byte budget ran out. */
const migrationEntry = z.object({
  moduleId: z.string(),
  version: z.string(),
  sql: z.string().nullable(),
  moves: z.record(z.string(), z.string()).optional(),
  discards: z.record(z.string(), z.string()).optional(),
  declarationsLeftOut: z.literal(true).optional(),
  edited: z.enum(['sql', 'declarations']).optional(),
});

/** The migrations a version adds on top of another (contracts `MigrationDiff`). */
const migrationDiff = z.object({
  baseline: z.enum(['version', 'none', 'unavailable']),
  added: z.array(migrationEntry),
  changed: z.array(migrationEntry),
  total: z.number().int(),
  truncated: z.boolean(),
});

/** The Durable Object classes a version adds or removes (contracts `StoreClassDiff`). */
const storeClassDiffOut = z.union([
  z.object({
    known: z.literal(true), added: z.array(z.string()), removed: z.array(z.string()), relisted: z.boolean(),
    // Where the installs keep sign-in, when the release changes it.
    signIn: z.object({ store: z.enum(['new', 'returning', 'left']), dropped: z.array(z.string()) }).optional(),
  }),
  z.object({ known: z.literal(false), unrecorded: z.enum(['serving', 'incoming', 'both']) }),
]);

/** One app a promotion breaks (contracts `exportBreak`), without the enums and id formats: it is shown to a person, never keyed on. */
const exportBreakOut = z.object({
  tenantId: z.string(),
  scopeId: z.string(),
  vertical: z.string(),
  version: z.string().nullable(),
  type: z.string(),
  schemaVersion: z.number().int(),
  incoming: z.number().int().nullable(),
});

/**
 * What promoting a version to `prod` would change (#1677): the permission surface and the
 * SQL, each against what `prod` serves now, whom the promotion breaks, and the binding an
 * acknowledgement of THIS review carries. A `null` is "cannot show", never "no change".
 */
export const promotionReviewRow = z.object({
  serving: z.object({ versionId: z.string(), version: z.string().optional() }).nullable(),
  incoming: z.object({ versionId: z.string(), version: z.string().optional() }),
  // A registry or SQL diff this dashboard cannot parse reads as "cannot show": the dialog then
  // asks for the acknowledgement it would ask for anyway, instead of the review failing to open.
  servingRegistry: orNull(permissionRegistry, 'promotionReview.servingRegistry'),
  incomingRegistry: orNull(permissionRegistry, 'promotionReview.incomingRegistry'),
  migrations: orNull(migrationDiff, 'promotionReview.migrations'),
  /** The Durable Object classes added or removed. Null is "not known". */
  classes: orNull(storeClassDiffOut, 'promotionReview.classes'),
  /** The acknowledgements the registry will ask for, by its own rule; the dialog asks by this, not by what the diffs show. */
  needs: z.object({ permissionChange: z.boolean(), migrationChange: z.boolean() }).nullable(),
  /** This tenant's own apps the promotion breaks by name, other tenants' as a count (#1705). Declared loosely: see the note on version skew above. */
  exportBreaks: z.object({ affected: z.array(exportBreakOut), otherTenants: z.number().int().optional() }).nullable(),
  review: reviewBindingOut.nullable(),
});

/**
 * One recorded go-live: what a channel started serving, what it replaced, who moved the pointer
 * and exactly when — the rollback picker's row. `at` is also the instant a point-in-time data
 * restore would rewind to.
 */
export const channelHistoryRow = channelHistoryEntry.pick({ id: true, versionId: true, fromVersionId: true, actor: true, at: true });

/** One recorded operational failure of a pushed vertical (#559) — a deploy, preview or provision the platform could not do. */
export const deployFailureRow = opsFailureEntry.pick({
  id: true,
  operation: true,
  stage: true,
  scopeId: true,
  status: true,
  message: true,
  /** The upstream provider's trace handle, when the message carried one. */
  reference: true,
  at: true,
});

/** Failures grouped by shape (#1233): counts cover the 90-day evidence window, not all time. */
export const failureGroupRow = z.object({
  fingerprint: z.string(),
  operation: z.string(),
  stage: z.string().nullable(),
  code: z.string().nullable(),
  origin: z.string().nullable(),
  count: z.number().int(),
  firstSeen: z.string(),
  lastSeen: z.string(),
  lastMessage: z.string(),
  lastStatus: z.number().int().nullable(),
});

/** One version as a release (#1236): push instant, go-live moment, adoption and the version-stamped health facts. */
export const releaseRow = z.object({
  versionId: z.string(),
  version: z.string(),
  pushedAt: z.string(),
  origin: z.string().nullable(),
  schemaChange: z.boolean(),
  wentLiveAt: z.string().nullable(),
  isProd: z.boolean(),
  isServing: z.boolean(),
  scopesPinned: z.number().int(),
  failures: z.number().int(),
  /** Null = metrics unavailable, which is not zero traffic. */
  requests: z.number().nullable(),
  errors: z.number().nullable(),
});

/** The release ledger (#1236). */
export const releasesView = z.object({
  releases: z.array(releaseRow),
  /** Scopes with no pin: they follow prod, so belong to whatever `isProd` points at. */
  scopesTrackingProd: z.number().int(),
  metricsAvailable: z.boolean(),
});

/** One plotted bucket of traffic, zero-filled worker-side (#1236). */
const trafficBucket = z.object({
  start: z.string(),
  requests: z.number(),
  errors: z.number(),
  durationP95: z.number().nullable(),
  /** 2xx + 3xx and 4xx (#1693) — both present or both absent. */
  green: z.number().optional(),
  yellow: z.number().optional(),
});

/** The release chart's series (#1236): traffic over the window with every push and go-live drawn on it. */
export const trafficSeries = z.object({
  window: z.object({ since: z.string(), until: z.string() }).optional(),
  buckets: z.array(trafficBucket),
  markers: z.array(z.object({ at: z.string(), kind: z.enum(['pushed', 'went-live']), version: z.string(), versionId: z.string() })),
  bucketMinutes: z.number(),
  /** False = the plane cannot bucket; the chart says so instead of drawing silence. */
  available: z.boolean(),
  /** The version prod was running when the window opened. */
  liveAtStart: z.object({ version: z.string(), versionId: z.string() }).optional(),
  /** True = the app runs prod's newest version; only then may the history name what it ran. */
  runsProdHead: z.boolean().optional(),
});

const flowNode = z.object({
  id: z.string(), kind: z.enum(['trigger', 'module', 'event', 'connection', 'egress']), label: z.string(), sublabel: z.string().nullable(),
  observed: z.number().nullable(), silent: z.boolean(), stale: z.boolean(), status: z.enum(['ok', 'warn', 'danger']),
  title: z.string(), x: z.number(), y: z.number(), w: z.number(), h: z.number(),
});
export const appFlowView = z.object({
  findings: z.object({
    available: z.boolean(), observedComplete: z.boolean(), declaredComplete: z.boolean(),
    findings: z.array(z.object({ kind: z.enum(['unemitted', 'unconsumed', 'stale', 'unconnected-provider', 'unhealthy-provider']), subject: z.string(), moduleId: z.string().nullable(), detail: z.string() })),
    declaredTypes: z.number(), observedTypes: z.number(),
  }),
  graph: z.object({
    available: z.boolean(), nodes: z.array(flowNode),
    edges: z.array(z.object({ from: z.string(), to: z.string(), kind: z.enum(['triggers', 'emits', 'consumes', 'uses']), title: z.string() })),
    width: z.number(), height: z.number(), partialObservation: z.boolean(), declaredComplete: z.boolean(),
  }),
  operations: z.object({
    rows: z.array(z.object({ operation: z.string(), events: z.number().nullable(), lastSeen: z.string().nullable(),
      refusals: z.number().nullable(), refusedOnly: z.boolean() })),
    observedComplete: z.boolean(),
    refusals: z.object({ complete: z.boolean(), held: z.number(), counted: z.number(), since: z.string().nullable() }).nullable(),
  }),
  connectionSweep: z.object({
    rows: z.array(z.object({ connectionId: z.string(), provider: z.string(), label: z.string(), status: z.string(),
      lastSweptAt: z.string().nullable(), lastOutcomeFailed: z.boolean().nullable(), unknown: z.boolean(), idle: z.boolean() })),
    windowDays: z.number(), idleCount: z.number(),
  }),
});
const coverageField = z.object({ field: z.string(), returned: z.boolean(), erasable: z.boolean() });
export const fieldCoverageView = z.object({
  available: z.boolean(), entities: z.array(z.object({ entity: z.string(), table: z.string(),
    fields: z.array(coverageField), neverReturned: z.array(coverageField) })),
  declared: z.number(), returned: z.number(), neverReturnedErasable: z.number(), operations: z.number(),
});
export const fieldReadsView = z.object({
  available: z.boolean(), source: z.string(),
  window: z.object({ since: z.string(), until: z.string() }).optional(),
  groups: z.array(z.object({
    sampleRate: z.number().nullable(), armedRequests: z.number(), refused: z.number(),
    operations: z.array(z.object({ operation: z.string(), responses: z.number(), fields: z.array(z.object({
      field: z.string(), present: z.number(), empty: z.number(), absent: z.number(), eligible: z.number(),
      sampleRate: z.number().nullable(), window: z.object({ since: z.string(), until: z.string() }),
    })) })),
    notObservedReturned: z.array(z.object({ operation: z.string(), field: z.string() })),
  })),
});
export const appFailuresView = z.object({
  entries: z.array(z.object({ id: z.string(), at: z.string(), kind: z.enum(['sweep', 'operation']), operation: z.string(),
    stage: z.string().nullable(), message: z.string().nullable(), code: z.string().nullable() })),
  unavailableSources: z.array(z.string()), incompleteSources: z.array(z.string()),
  /** #4374: the app's mails waiting for the platform's daily mail quota to come back; null when unread. */
  quotaWaiting: z.number().nullable().optional(),
});
export const appOverlaysView = z.object({
  unavailableSources: z.array(z.string()).optional(), incompleteSources: z.array(z.string()).optional(),
  markers: z.array(z.object({ at: z.string(), kind: z.enum(['migration', 'run-failed', 'failure']), label: z.string(), detail: z.string().nullable() })),
  spans: z.array(z.object({ from: z.string(), to: z.string(), kind: z.literal('stale'), label: z.string() })),
  truncated: z.boolean(),
});

/** Read-only observability responses. Plane-owned labels stay strings across deploy skew. */
export const observabilityRow = z.object({
  vertical: z.string(), version: z.string(), versionId: z.string().nullable(), service: z.string(),
  requests: z.number(), errors: z.number(), subrequests: z.number(), cpuTimeP50: z.number(), cpuTimeP99: z.number(),
});
const observabilityLogEvent = z.object({
  timestamp: z.number().nullable(), level: z.string().nullable(), message: z.string().nullable(),
  service: z.string().nullable(), outcome: z.string().nullable(), trigger: z.string().nullable(),
  invocation: z.string().nullable(), entrypoint: z.string().nullable(), requestId: z.string().nullable(),
  invocationId: z.string().nullable().optional(), cpuTimeMs: z.number().nullable(), wallTimeMs: z.number().nullable(),
  raw: z.unknown().optional(),
});
export const tenantMetricsRow = z.object({
  scopeId: z.string(), vertical: z.string().nullable(), surface: z.string().nullable(),
  requests: z.number(), errors: z.number(), durationP50: z.number(), durationP95: z.number(),
  // #3709: the bytes served for the requests whose size the router knew, and the counts either
  // side of that line. Optional: a plane that predates them answers without.
  responseBytes: z.number().optional(), sizedRequests: z.number().optional(), unsizedRequests: z.number().optional(),
});
const tenantMetricsBucket = z.object({
  scopeId: z.string(), start: z.string(), bucketMinutes: z.number(), requests: z.number(), errors: z.number(),
  class2xx: z.number().optional(), class3xx: z.number().optional(), class4xx: z.number().optional(),
  durationP50: z.number(), durationP95: z.number().optional(),
});
export const connectorCallsView = z.object({
  available: z.boolean(),
  buckets: z.array(z.object({
    provider: z.string(), start: z.string(), bucketMinutes: z.number(), calls: z.number(), errors: z.number(),
    ok: z.number(), class4xx: z.number(), class5xx: z.number(), timeouts: z.number(), failed: z.number(),
    durationP50: z.number(), durationP95: z.number(),
  })),
});
/** D-91: the plane's answer for one app, and whether the person asking may change it. `inEffect` is the plane's word: one this build does not know is passed on, not refused after a save. */
export const appEgressPolicyView = egressPolicyView.extend({ inEffect: z.string(), mayManage: z.boolean() });

/**
 * D-86: this team's public reads per app and host. `available: false` when the plane has no egress
 * dataset to read (the route 501s there), which the screen shows as nothing rather than as "no reads".
 */
export const publicReadsView = z.object({
  available: z.boolean(),
  rows: z.array(z.object({
    app: z.string(), host: z.string(), reads: z.number(), bytes: z.number(), capped: z.number(), overBudget: z.number(),
  })),
});
export const businessVolumesView = z.object({
  window: z.object({ since: z.string(), until: z.string() }), bucketMinutes: z.number(),
  rows: z.array(z.object({
    scopeId: z.string(), entityType: z.string(), state: z.string(), terminal: z.boolean(), fromInitial: z.boolean(),
    operations: z.array(z.string()), today: z.number(), yesterday: z.number(),
    buckets: z.array(z.object({ start: z.string(), count: z.number() })),
  })),
  apps: z.array(z.object({ scopeId: z.string(), unavailable: z.enum(['no-version', 'no-moves', 'not-yet-available']).nullable() })),
});
export const teamTrafficSeries = z.object({
  window: z.object({ since: z.string(), until: z.string() }).optional(),
  series: z.array(z.object({ scopeId: z.string(), buckets: z.array(trafficBucket) })),
  bucketMinutes: z.number(), available: z.boolean(),
});
export const appMetricsView = z.object({
  available: z.boolean(), cap: z.number().nullable(),
  rows: z.array(z.object({ scopeId: z.string(), requests: z.number().nullable(), errors: z.number().nullable(), p95: z.number().nullable() })),
});
export const requestVolumeView = z.object({
  bucketMs: z.number(),
  buckets: z.array(z.object({ start: z.string(), info: z.number(), warn: z.number(), error: z.number(), unrecorded: z.number() })),
  estimated: z.boolean(),
});
export const requestFacetsView = z.object({
  total: z.number(), facets: z.record(z.string(), z.array(z.object({ value: z.union([z.string(), z.number()]), count: z.number() }))),
  estimated: z.boolean(),
});
const requestRecordView = z.object({
  timestamp: z.number().nullable(), invocationId: z.string().nullable(), scopeId: z.string().nullable(),
  vertical: z.string().nullable(), surface: z.string().nullable(), method: z.string().nullable(),
  path: z.string().nullable(), status: z.number().nullable(), threw: z.boolean(), durationMs: z.number().nullable(),
  level: z.string().nullable(), operation: z.string().nullable(), problemCode: z.string().nullable(),
  principalKind: z.string().nullable(), eventCount: z.number().nullable(),
  // #2762: optional, so a source that predates it reads as not recorded.
  logLines: z.number().nullable().optional(), eventTypes: z.array(z.string()),
  entities: z.array(z.string()),
  // #2762: the lifecycle moves the request caused; optional, so an older plane reads as not recorded.
  transitions: z.array(z.object({ entity: z.string(), from: z.string().nullable(), to: z.string() })).nullable().optional(),
  versionId: z.string().nullable(), kind: z.string().optional(),
  outcome: z.string().nullable().optional(), eventType: z.string().nullable().optional(),
  eventId: z.string().nullable().optional(), attempt: z.number().nullable().optional(),
  latenessMs: z.number().nullable().optional(),
  outboundCalls: z.array(z.object({
    host: z.string(), path: z.string(), method: z.string(), status: z.number().nullable(),
    outcome: z.string(), durationMs: z.number(), atMs: z.number(), reason: z.string().optional(),
  })).optional(),
  outboundCallsDropped: z.number().optional(),
});
/** A filter the query carries once per selected value (`?level=warn&level=error`). */
const repeated = z.array(z.string()).optional();
const appRequestInput = z.object({
  scopeId: z.string().min(1), hours: z.string().optional(), since: z.string().optional(), until: z.string().optional(),
  level: repeated, operation: repeated, principalKind: repeated, problemCode: repeated, surface: repeated, status: repeated,
  kind: repeated, entity: repeated, path: repeated, state: repeated, buckets: z.string().optional(), facet: z.string().optional(), limit: z.string().optional(),
  search: z.string().optional(),
});
/** #2762: the Lines histogram — a `ctx.log` line may be debug, a request line never is. */
export const lineVolumeView = z.object({
  bucketMs: z.number(),
  buckets: z.array(z.object({ start: z.string(), debug: z.number(), info: z.number(), warn: z.number(), error: z.number(), unrecorded: z.number() })),
  estimated: z.boolean(),
});
/** #2762: the Lines counts' query — its facets, a pattern, and the window. */
const appLineCountInput = z.object({
  scopeId: z.string().min(1), hours: z.string().optional(), since: z.string().optional(), until: z.string().optional(),
  level: repeated, operation: repeated, principalKind: repeated, template: z.string().optional(), buckets: z.string().optional(),
});
export const logPatternsView = z.object({
  total: z.number(), bucketMs: z.number(),
  patterns: z.array(z.object({
    template: z.string(), count: z.number(), share: z.number(),
    levels: z.object({ debug: z.number(), info: z.number(), warn: z.number(), error: z.number() }),
    dominant: z.string(), buckets: z.array(z.object({ start: z.string(), count: z.number() })),
  })),
  truncated: z.boolean(), estimated: z.boolean(),
});

/** One install still bound to a vertical (#1592). */
export const boundScopeRow = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  status: z.string(),
  /** A preview or snapshot fork: retiring deletes it, and it is never moved. */
  fork: z.boolean(),
  movable: z.boolean(),
  verticalVersionId: z.string().nullable(),
  createdAt: z.string(),
  /** Names that go offline first when this scope is retired. */
  hostnames: z.array(z.string()),
});

/** What one install's Move would apply (#2347), and the binding its acknowledgement carries. */
export const moveReviewRow = z.object({
  scopeId: z.string(),
  slug: z.string(),
  base: z.object({ vertical: z.string(), versionId: z.string() }).nullable(),
  target: z.object({ vertical: z.string(), versionId: z.string() }),
  digestsMatch: z.boolean(),
  migrations: orNull(migrationDiff, 'moveReview.migrations'),
  /** The Durable Object classes the move adds or removes. Null is "not known". */
  classes: orNull(storeClassDiffOut, 'moveReview.classes'),
  /** The SQL is shown only to an owner of both verticals; the digests and the binding still are. */
  migrationsWithheld: z.boolean(),
  /** What the install keeps under its app's name that a move onto another app leaves, and is refused over. */
  storesNotMoved: z.array(z.string()).optional(),
  review: reviewBindingOut,
});

/** One builder preview of a vertical (#509): a scope with data bound to a version, at its own `--<tag>` URL. */
export const previewRow = z.object({
  scopeId: z.string(),
  tag: z.string().nullable(),
  versionId: z.string().nullable(),
  forkedFrom: z.string().nullable(),
  expiresAt: z.string().nullable(),
  hostname: z.string().nullable(),
  url: z.string().nullable(),
  /** What an external issuer would need registered (#1704). */
  callbackUrl: z.string().nullish(),
});

/** The result of creating a preview, or of re-using one by tag (`reused`). */
export const previewCreated = z.object({
  scopeId: z.string(),
  hostname: z.string(),
  url: z.string(),
  versionId: z.string(),
  reused: z.boolean(),
  auth: previewAuthOut.optional(),
  notes: z.array(z.string()).optional(),
});

/** A hostname bound to a preview's scope: where issuance stands and what to publish. */
export const previewDomainRow = z.object({
  hostname: z.string(),
  scopeId: z.string(),
  surface: z.string(),
  status: z.string(),
  statusNote: z.string().nullish(),
  canonical: z.boolean(),
  createdAt: z.string(),
  /** The Cloudflare-for-SaaS handle of a custom domain; null for a platform mint. */
  customHostnameId: z.string().nullish(),
  // `status` is `null` before a poll, and the contract's record defaults it, so its key may be absent.
  validationRecords: z.array(z.object({ type: z.string(), name: z.string(), value: z.string(), status: z.string().nullish() })).optional(),
});

const appReleaseSide = z.object({
  versionId: z.string(), version: z.string().nullable(), requests: z.number().nullable(),
  errors: z.number().nullable(), cpuTimeP50: z.number().nullable(), cpuTimeP99: z.number().nullable(),
});

/**
 * A document the control plane keeps for a version and this worker only carries: a permission
 * registry, an emitted model, a lifecycle and its replayed counts, a version's static files. The
 * plane parsed it when the version was pushed; parsing it again with this worker's contracts would
 * turn version skew between the two into an empty tab, and stripping would drop what a newer plane
 * says. So it goes out as the plane answered it, and the client states its type.
 */
const planeDocument = z.unknown();

/** The per-app Deployments tab: one page of versions, plus what THIS scope runs and whether the team pushed it. */
export const appDeploymentsView = deploymentBase.extend({
  owned: z.boolean(),
  /** The version this scope is bound to: a pointer, which the router dispatches on only for a scope with no serving script. */
  boundVersionId: z.string().nullable(),
  /**
   * The version this scope RUNS: what its serving script runs, which the bound version can lag or
   * lead (a `prod` rolled back), else the bound version. Optional, so a client older than the field
   * reads `boundVersionId` as it did.
   */
  runningVersionId: z.string().nullable().optional(),
  nextCursor: z.string().nullable(),
});

/** One version, as an install's release notice names it (K-65, #3539 part 3). */
const noticeVersion = z.object({ versionId: z.string(), version: z.string() });

/**
 * What an install is told (K-65, #3539 part 3), derived by the plane on each read: what it runs, the
 * update it was given within the major its script serves (K-33's badge, and when it landed), and a
 * newer major it moves to only by the team's choice, with the date its own major ends. Each is null
 * when there is nothing to say; all three are null on a plane that predates the read.
 */
export const appReleaseNoticeView = z.object({
  running: noticeVersion.extend({ major: z.number().nullable() }).nullable(),
  // The plane's badge (`code-only` / `schema-change` today), open as #2401's skew rule has it. `at`
  // is when the update landed: null when only the app's version pointer says it moved, absent from
  // a plane that predates it.
  update: z.object({ from: noticeVersion, to: noticeVersion, badge: z.string(), at: z.string().nullish() }).nullable(),
  newerMajor: noticeVersion.extend({ major: z.number().nullable(), endsAt: z.string() }).nullable(),
  // #3374 (c): the version the app runs stops being served at `retiresAt` (K-58 step 7). Null when
  // it has no date, and from a plane that predates it.
  retirement: noticeVersion.extend({ retiresAt: z.string() }).nullable(),
});

/**
 * The install review of one version, as the install form and the move to a newer major draw it
 * (D-84, #3614, plugin-listing.md §5/§6): a reading of the plane's review, every fact it has, and
 * the review's digest. Null when there is no version to review, or the plane reviews another one.
 */
export const installReviewView = z.object({
  review: z
    .object({
      versionId: z.string(), version: z.string(), major: z.number().nullable(), digest: z.string(),
      // The permission half as `PERMISSIONS.md` writes it: keys, roles, coverage, entity-grant shapes
      // (`review-permissions.ts`). Null when the version records no readable permission registry.
      permissionsMd: z.string().nullable(),
      // The registry beyond that: exports, imports, delegations, connection landings, connectors'
      // grants, stores, scope types, issuer scopes, each row as one line.
      registry: z.array(z.object({ name: z.string(), rows: z.array(z.string()) })),
      // What the installing admin is granted, each key with what it allows where the version says.
      ownerGrants: z.array(z.object({ key: z.string(), description: z.string().nullable() })),
      outbound: z.array(z.string()),
      // `asks`: what a person types to connect it. `readable`: the secrets among them the app's own
      // code is handed. `typedHost`: it may call the server whose address that person types.
      connectors: z.array(z.object({
        name: z.string(), description: z.string(), asks: z.array(z.string()), readable: z.array(z.string()),
        typedHost: z.boolean(), detail: z.string(),
      })),
      publicReadMaxBytes: z.number().nullable(),
      // The other apps of the team it names. `people`: it also takes its people from that one.
      apps: z.array(z.object({ app: z.string(), people: z.boolean() })),
      dependencies: z.array(z.string()),
      contracts: z.array(z.object({ name: z.string(), rows: z.array(z.string()) })),
      // null: the plane holds no migration set for it, which is not the same as none.
      migrations: z.number().nullable(),
      // The manifest fields the plane could not read: absent from this view, never "declares none".
      unreadable: z.array(z.string()),
    })
    .nullable(),
});

/** The running version and an available update's, each with one document the plane holds for it. */
const versionPairOf = <K extends string>(key: K) => {
  const side = z.object({ versionId: z.string().nullable(), version: z.string().nullable(), [key]: planeDocument });
  return z.object({ running: side, update: side.nullable() });
};

/** A schedule's or a freshness unit's recent sweep rows, which the plane writes and nothing here parses. */
const sweepRunView = z.looseObject({
  id: z.string(), outcome: z.string(), at: z.string(), error: z.string().nullish(),
  elapsedMs: z.number().nullish(), observedAt: z.string().nullish(),
});

/** Schedule and freshness health (`schedules.ts`): the verdicts are this worker's own. */
export const appSchedulesView = z.object({
  running: z.object({ versionId: z.string().nullable(), version: z.string().nullable() }),
  schedules: z.array(z.object({
    operation: z.string(), moduleId: z.string(), everyMinutes: z.number(), permissions: z.array(z.string()),
    lastRun: sweepRunView.nullable(), nextDueAt: z.string().nullable(),
    health: z.enum(['healthy', 'overdue', 'never-run', 'sweeper-silent']), runs: z.array(sweepRunView),
  })).nullable(),
  freshness: z.array(z.object({
    eventType: z.string(), moduleId: z.string(), withinHours: z.number(), observedAt: z.string().nullable(),
    health: z.enum(['fresh', 'stale', 'never-seen', 'sweeper-silent']), runs: z.array(sweepRunView),
  })).nullable(),
  lastSweepAt: z.string().nullable(),
});

/** The process map (`process-map.ts`): a declared lifecycle replayed over a period and the one before. */
export const processMapView = z.object({
  versionId: z.string().nullable(),
  processes: z.array(z.object({ entity: z.string(), initial: z.string(), states: z.number(), edges: z.number() })),
  entity: z.string().nullable(),
  lifecycle: planeDocument,
  period: z.enum(['24h', '7d', '30d']),
  current: planeDocument,
  previous: planeDocument,
  unavailable: z.enum(['no-version', 'no-lifecycles', 'not-yet-available']).nullable(),
});

// These vocabularies are written by the deployed app's kernel, which may be newer
// than this dashboard. Preserve its value for the person reading the record.
const historyEntryOut = historyEntry.extend({ piiClass: z.string() });
const eventDeliveryOut = eventDelivery.extend({ state: z.string() });
// Plane-owned status tokens may change independently of this dashboard. Accept
// JSON scalars only; the view treats anything except known-good values as limited.
const planeScalar = z.union([z.string(), z.number(), z.boolean()]).nullable().optional();
const usageDayShare = z.object({ vertical: z.string().nullable(), value: z.number().int() });
export const meteredUsageOut = z.object({
  readAt: z.string(),
  retention: z.object({ storageMonths: z.number().int(), modelDays: z.number().int(), buildDays: z.number().int().optional(), requestMonths: z.number().int().nullable() }),
  storage: z.object({
    // Plane-owned vocabulary: currently unavailable/empty/not-sampled/complete/partial/stale/failing/truncated.
    state: planeScalar,
    bytes: z.number().int().nullable(), estimated: planeScalar, basis: planeScalar,
    lowerBound: planeScalar, truncatedReason: planeScalar,
    sampled: z.number().int(), total: z.number().int(), failing: z.number().int(),
    oldestReadAt: z.string().nullable(), excluded: z.array(planeScalar),
  }),
  requests: z.object({
    // Plane-owned coverage and estimate status; currently unavailable/empty/complete/partial/truncated.
    state: planeScalar,
    requests: z.number().int().nullable(), estimated: planeScalar, lowerBound: planeScalar, truncatedReason: planeScalar,
    coveredDays: z.number().int(), totalDays: z.number().int(), sinceDay: z.string(), untilDay: z.string(),
    lastReadAt: z.string().nullable(),
    byVertical: z.array(z.object({ vertical: z.string().nullable(), requests: z.number().int() })),
    breakdownTruncated: z.boolean(),
  }),
  models: z.object({
    // Plane-owned coverage; currently unavailable/empty/complete/truncated.
    state: planeScalar,
    calls: z.number().int().nullable(), reportedCalls: z.number().int(), inputTokens: z.number().int().nullable(), outputTokens: z.number().int().nullable(),
    estimated: planeScalar, lowerBound: planeScalar, since: z.string(), until: z.string(),
    truncatedReason: planeScalar,
    oldestRecordedAt: z.string().nullable(), newestRecordedAt: z.string().nullable(),
    byVerticalModel: z.array(z.object({ vertical: z.string(), model: z.string(), calls: z.number().int(), reportedCalls: z.number().int(), inputTokens: z.number().int().nullable(), outputTokens: z.number().int().nullable() })),
    breakdownTruncated: z.boolean(),
  }),
  // Absent from a plane deployed before this field. Only builds that produced a release, queue left out.
  builds: z.object({
    // Plane-owned coverage; currently unavailable/empty/complete/truncated.
    state: planeScalar,
    builds: z.number().int().nullable(), ms: z.number().int().nullable(), lowerBound: planeScalar, since: z.string(), until: z.string(),
    byVertical: z.array(z.object({ vertical: z.string(), builds: z.number().int(), ms: z.number().int() })),
    breakdownTruncated: z.boolean(),
  }).optional(),
  // Absent from a plane deployed before this field. The team's code reviews, the one priced figure
  // here: tokens, what they would cost at the platform's rate, and what is charged (nothing while
  // `zeroRated`). Money is a decimal string of US dollars.
  reviews: z.object({
    // Plane-owned coverage; currently unavailable/empty/complete/truncated.
    state: planeScalar,
    calls: z.number().int().nullable(), reportedCalls: z.number().int(),
    inputTokens: z.number().int().nullable(), outputTokens: z.number().int().nullable(),
    unpriced: z.number().int(), wouldCostUsd: z.string().nullable(), chargedUsd: z.string().nullable(),
    zeroRated: z.boolean(), lowerBound: planeScalar, since: z.string(), until: z.string(),
  }).optional(),
  // One row per closed UTC day. A null is a day with no reading behind it, never a day of no usage.
  days: z.array(z.object({
    day: z.string(),
    requests: z.number().int().nullable(),
    requestsByVertical: z.array(usageDayShare),
    modelCalls: z.number().int().nullable(),
    tokens: z.number().int().nullable(),
    tokensByVertical: z.array(usageDayShare),
    storedBytes: z.number().int().nullable(),
    storedScopes: z.number().int(),
  })),
});
export type MeteredUsageOut = z.infer<typeof meteredUsageOut>;
// #3316: contracts' `tenantPlatformUsage`, with every vocabulary the plane owns (`state`, `kind`,
// `chargedUsd`) open, as #2401 asks of a declared output. Price only: nothing here names a cost or a
// markup, and the handler's parse drops whatever else a newer plane answers with.
const platformQuantitiesOut = z.object({
  rowsWritten: z.string(), rowsRead: z.string(), storage: z.string(), requests: z.string(),
  cpu: z.string(), doRequests: z.string(), duration: z.string(),
  // Containers (#3316): a plane from before them answers none, which is none used.
  containerMemory: z.string().default('0'), containerCpu: z.string().default('0'),
  containerDisk: z.string().default('0'), containerEgress: z.string().default('0'),
  // K-69: the rows a fixed cadence ran, carved out of the two rows figures, written and read together.
  // Absent where the plane did not count them (`scheduledWakesCounted`), and then the rows hold them.
  scheduledWakes: z.string().optional(),
});
const platformAppOut = { vertical: z.string().nullable(), kind: z.string(), wouldCostUsd: z.string() };
// What each dimension's quantities would cost at the platform's price, keyed like the quantities: the
// bar's "why". A plane from before it answers none, so it is optional and the chart says less.
const platformPricesOut = platformQuantitiesOut;
export const platformUsageOut = z.object({
  since: z.string(), until: z.string(), readAt: z.string(),
  state: z.string(), readDays: z.number().int(), totalDays: z.number().int(), lastReadAt: z.string().nullable(),
  wouldCostUsd: z.string(), liveWouldCostUsd: z.string(), previewWouldCostUsd: z.string(), chargedUsd: z.string(),
  quantities: platformQuantitiesOut,
  apps: z.array(z.object({ ...platformAppOut, quantities: platformQuantitiesOut })),
  days: z.array(z.object({
    day: z.string(), read: z.boolean(),
    wouldCostUsd: z.string().nullable(), liveWouldCostUsd: z.string().nullable(), previewWouldCostUsd: z.string().nullable(),
    quantities: platformQuantitiesOut.nullable(),
    wouldCostByDimension: platformPricesOut.nullable().optional(),
    byApp: z.array(z.object({ ...platformAppOut, wouldCostByDimension: platformPricesOut.optional() })),
  })),
  truncated: z.boolean(),
  scheduledWakesCounted: z.boolean().optional(),
});
// D-88: contracts' `teamBillingAllowance`, with the vocabulary the plane owns (`state`) open, as #2401
// asks of a declared output. Price only.
export const billingAllowanceOut = z.object({
  month: z.string(), readAt: z.string(),
  allowanceUsd: z.string().nullable(), usedUsd: z.string(), remainingUsd: z.string().nullable(), overUsd: z.string().nullable(),
  lowerBound: z.boolean(),
  platform: z.object({
    usedUsd: z.string(), liveUsd: z.string(), previewUsd: z.string(),
    closedDays: z.number().int(), readDays: z.number().int(), through: z.string().nullable(), state: z.string(),
    byDimension: platformPricesOut, truncated: z.boolean(),
  }),
  models: z.object({
    usedUsd: z.string(), calls: z.number().int(), unpriced: z.number().int(), zeroRatedCalls: z.number().int(), until: z.string(),
  }),
  // D-88's serving ceiling (#3186): present while the plane runs it and it applies to this team.
  servingCeiling: z.object({ ceilingUsd: z.string(), heldUntil: z.string().nullable() }).optional(),
  // D-88's pause of a cardless team's background work at its allowance: present while the plane runs it.
  backgroundPause: z.object({ pausedUntil: z.string().nullable() }).optional(),
  // D-88 amendment (2026-12-24, #3186): staff marked this team, or the team that pays for it, not billed.
  // `until` is when the mark ends, null for no end. The reason staff wrote is never in it.
  notBilled: z.object({ until: z.string().nullable() }).optional(),
});
export const billingCardOut = z.object({ hasCard: z.boolean(), notBilled: z.object({ until: z.string().nullable() }).optional() });
/** A path on this dashboard to come back to (`/acme-x1y2z3/billing`): never another origin. */
export const dashboardReturnPath = z.string().max(512).regex(/^\/(?![/\\])[^\s]*$/, 'a path on this dashboard');
interface EventEffectsOut {
  event: z.infer<typeof historyEntryOut>;
  deliveries: z.infer<typeof eventDeliveryOut>[];
  effects: EventEffectsOut[];
}
export const eventEffects: z.ZodType<EventEffectsOut> = z.object({
  event: historyEntryOut, deliveries: z.array(eventDeliveryOut), effects: z.array(z.lazy(() => eventEffects)),
});
const effectsTree = z.object({ root: eventEffects.nullable(), terminal: z.string(), count: z.number() });

/**
 * #3628: the plane's trace, with each vocabulary the plane owns (a hop's kind and result, an awaited
 * hop's kind, a source's state) widened to a string, per the VERSION SKEW rule: a plane that learns a
 * new hop kind must not fail this route. The panel draws a kind it does not know by its own name.
 */
const openTraceSource = z.object({ state: z.string(), detail: z.string().nullable() });
const dashboardTraceView = traceView.extend({
  hops: z.array(traceHop.extend({ kind: z.string(), result: z.string() })),
  awaiting: z.array(traceAwaiting.extend({ kind: z.string() })),
  // `deliveries` (#3472) is the plane's optional fourth source, present only where the plane turns it
  // on. Declared here so the route's output parse does not strip it; absent, the answer is as before.
  sources: z.object({ logs: openTraceSource, lake: openTraceSource, broker: openTraceSource, deliveries: openTraceSource.optional() }),
});

const studioApproval = z.object({ slug: z.string(), name: z.string(), entitlements: z.array(z.string()) });

/** The `reason` on `precondition_failed` when a plugin's uninstall comes without the confirmation that its export was offered (D-84). */
export const PLUGIN_EXPORT_NOT_OFFERED = 'plugin_export_not_offered' as const;

export const dashboardRoutes = defineRoutes({
  'dashboard/list-entitlements': {
    summary: "Read this team's entitlement grants (owner or admin)",
    output: z.array(z.object({
      key: z.string().min(1),
      quota: z.number().int().positive().optional(),
      expiresAt: z.string().optional(),
    })),
    http: { method: 'GET', path: '/entitlements' },
  },
  'dashboard/read-metered-usage': {
    summary: "Read this team's persisted metered usage (owner or admin). Only code reviews are priced: what they would cost, and what is charged",
    output: meteredUsageOut,
    http: { method: 'GET', path: '/metered-usage' },
  },
  'dashboard/read-platform-usage': {
    summary: "What this team's apps used of the platform per day, and what it would cost at the platform's price (owner or admin). Price only; usage over the free allowance is charged monthly from January 2027",
    input: z.object({ days: z.number().int().min(1).max(92).optional() }),
    output: platformUsageOut,
    http: { method: 'GET', path: '/platform-usage' },
  },
  'dashboard/read-billing-allowance': {
    summary: "This team's month against its free allowance, at the platform's price (owner or admin). Price only; usage over the free allowance is charged monthly from January 2027",
    input: z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() }),
    output: billingAllowanceOut,
    http: { method: 'GET', path: '/billing/allowance' },
  },
  // D-88: a team's card on file, saved on the platform's Stripe account through the billing app. The
  // browser names only the page to come back to, a path on this dashboard; the worker makes the URLs.
  'dashboard/read-billing-card': {
    summary: 'Whether this team has a card on file (owner or admin)',
    output: billingCardOut,
    http: { method: 'GET', path: '/billing/card' },
  },
  'dashboard/add-billing-card': {
    summary: "Open Stripe's page that saves a card for this team (owner or admin). Answers where to send the person",
    input: z.object({ returnPath: dashboardReturnPath }),
    output: z.object({ url: z.string(), live: z.boolean() }),
    http: { method: 'POST', path: '/billing/card' },
  },
  'dashboard/manage-billing-card': {
    summary: "Open the portal where this team replaces or removes its card (owner or admin). Answers where to send the person",
    input: z.object({ returnPath: dashboardReturnPath }),
    output: z.object({ url: z.string() }),
    http: { method: 'POST', path: '/billing/card/portal' },
  },
  'dashboard/refresh-billing-card': {
    summary: "Read this team's card from Stripe now, for a return from the card page (owner or admin)",
    output: z.object({ saved: z.boolean(), hasCard: z.boolean() }),
    http: { method: 'POST', path: '/billing/card/refresh' },
  },
  // -- apps: the read side (#2170) --------------------------------------------
  'dashboard/list-apps': {
    summary: "One page of this team's apps, newest first",
    input: z.object(pageInput),
    output: pageOutput(appRow),
    http: { method: 'GET', path: '/apps' },
  },
  'dashboard/get-app-install-steps': {
    summary: "An app's durable install record: directory, provision, activate, hostname, identity",
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.array(installStep),
    http: { method: 'GET', path: '/apps/{scopeId}/steps' },
  },
  'dashboard/get-app-concept': {
    summary: 'Read the running application description: omit section to list sections, then pass a section id and versionId to read it. Follow nextOffset for more text. Describes intended behavior, not live permissions or data.',
    input: z.object({
      scopeId: z.string().min(1),
      section: z.string().min(1).max(64).optional(),
      versionId: z.string().min(1).max(128).optional(),
      offset: z.coerce.number().int().min(0).max(65536).optional(),
    }),
    output: z.object({
      versionId: z.string().nullable(),
      sections: z.array(z.object({ id: z.string(), title: z.string() })),
      section: z.object({ id: z.string(), title: z.string(), paragraphs: z.array(z.string()) }).nullable(),
      nextOffset: z.number().nullable(),
      unavailable: z.enum(['no-version', 'not-published']).nullable(),
    }),
    http: { method: 'GET', path: '/apps/{scopeId}/concept' },
  },
  'dashboard/list-app-events': {
    summary: "One page of an app's lifecycle trail (Activity panel), newest first",
    input: z.object({ scopeId: z.string().min(1), ...pageInput }),
    output: pageOutput(appEvent),
    http: { method: 'GET', path: '/apps/{scopeId}/events' },
  },
  'dashboard/list-app-audit': {
    summary: "One page of the control-plane admin log for one of this team's apps, newest first",
    input: z.object({ scopeId: z.string().min(1), ...pageInput }),
    output: adminLogPageOutput,
    http: { method: 'GET', path: '/apps/{scopeId}/audit' },
  },
  'dashboard/get-app-flow': {
    summary: "The app's declared and observed flow",
    input: z.object({ scopeId: z.string().min(1) }),
    output: appFlowView,
    http: { method: 'GET', path: '/apps/{scopeId}/flow' },
  },
  'dashboard/get-app-field-coverage': {
    summary: "Fields declared by the app's running version and returnable by its operations",
    input: z.object({ scopeId: z.string().min(1) }),
    output: fieldCoverageView,
    http: { method: 'GET', path: '/apps/{scopeId}/field-coverage' },
  },
  'dashboard/get-app-field-reads': {
    summary: "Observed field presence in one app's responses",
    input: z.object({ scopeId: z.string().min(1), hours: z.string().optional() }),
    output: fieldReadsView,
    http: { method: 'GET', path: '/apps/{scopeId}/field-reads' },
  },
  'dashboard/get-app-traffic': {
    summary: "One installed app's traffic series and release markers",
    input: z.object({ scopeId: z.string().min(1), hours: z.string().optional(), since: z.string().optional(), until: z.string().optional() }),
    output: trafficSeries,
    http: { method: 'GET', path: '/apps/{scopeId}/traffic' },
  },
  'dashboard/get-app-failures': {
    summary: "Recent failures of one installed app",
    input: z.object({ scopeId: z.string().min(1), since: z.string().optional(), until: z.string().optional() }),
    output: appFailuresView,
    http: { method: 'GET', path: '/apps/{scopeId}/failures' },
  },
  'dashboard/get-app-overlays': {
    summary: "Migration, failure and stale markers over one app's traffic",
    input: z.object({ scopeId: z.string().min(1), hours: z.string().optional(), since: z.string().optional(), until: z.string().optional() }),
    output: appOverlaysView,
    http: { method: 'GET', path: '/apps/{scopeId}/overlays' },
  },
  // -- app Data browser: deployed scope data, kept outside the assistant ------
  'dashboard/list-app-tables': {
    summary: "The tables in one of this team's app scopes",
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.array(scopeTable),
    http: { method: 'GET', path: '/apps/{scopeId}/tables' },
  },
  'dashboard/read-app-table': {
    summary: "A bounded page of one of this app scope's tables",
    input: z.object({ scopeId: z.string().min(1), table: z.string().min(1), limit: z.coerce.number().int().positive().optional(), offset: z.coerce.number().int().nonnegative().optional() }),
    output: scopeTablePage,
    http: { method: 'GET', path: '/apps/{scopeId}/tables/{table}' },
  },
  'dashboard/facet-app-events': {
    summary: "Counts of one app scope's events by a selected dimension",
    input: z.object({ scopeId: z.string().min(1), groupBy: z.string().optional(), field: z.string().optional(), type: z.string().optional(), since: z.string().optional(), until: z.string().optional(), limit: z.coerce.number().optional() }),
    output: eventFacetResult.extend({ withheldReason: z.string().optional() }),
    http: { method: 'GET', path: '/apps/{scopeId}/facets' },
  },
  'dashboard/read-app-history': {
    summary: "One record's event history in this app scope",
    input: z.object({ scopeId: z.string().min(1), entityType: z.string(), entityId: z.string(), limit: z.coerce.number().optional(), cursor: z.string().optional() }),
    output: pageOutput(historyEntryOut),
    http: { method: 'GET', path: '/apps/{scopeId}/history' },
  },
  'dashboard/read-app-cause': {
    summary: "The causal chain leading to an event in this app scope",
    input: z.object({ scopeId: z.string().min(1), eventId: z.string(), maxDepth: z.coerce.number().optional() }),
    output: causeChain.extend({ chain: z.array(historyEntryOut), terminal: z.string() }),
    http: { method: 'GET', path: '/apps/{scopeId}/cause' },
  },
  'dashboard/read-app-effects': {
    summary: "The event tree caused by one event in this app scope",
    input: z.object({ scopeId: z.string().min(1), eventId: z.string(), maxNodes: z.coerce.number().optional() }),
    output: effectsTree,
    http: { method: 'GET', path: '/apps/{scopeId}/effects' },
  },
  'dashboard/read-app-invocation': {
    summary: "The events emitted by one invocation in this app scope",
    input: z.object({ scopeId: z.string().min(1), invocationId: z.string(), limit: z.coerce.number().optional() }),
    output: z.object({ events: z.array(historyEntryOut), truncated: z.boolean() }),
    http: { method: 'GET', path: '/apps/{scopeId}/invocation' },
  },
  'dashboard/list-app-denials': {
    summary: "One page of permission refusals in this app scope",
    input: z.object({ scopeId: z.string().min(1), until: z.string().optional(), limit: z.coerce.number().optional() }),
    output: z.object({ entries: z.array(permissionDenial), limit: z.number() }),
    http: { method: 'GET', path: '/apps/{scopeId}/denials' },
  },
  'dashboard/list-app-dead-letters': {
    summary: "One page of dead-lettered deliveries in this app scope",
    input: z.object({ scopeId: z.string().min(1), limit: z.coerce.number().optional(), cursor: z.string().optional() }),
    output: pageOutput(deadLetter),
    http: { method: 'GET', path: '/apps/{scopeId}/dead-letters' },
  },
  'dashboard/list-app-broker-dead-letters': {
    summary:
      "The messages this app's delivery broker gave up on, oldest first, with their content: owners and admins only",
    input: z.object({
      scopeId: z.string().min(1),
      receiver: z.string().min(1).max(200).optional(),
      limit: z.coerce.number().int().min(1).max(BROKER_DEAD_LETTERS_MAX).optional(),
    }),
    // `available: false` while the app runs no broker (K-74 is rolled out per tenant).
    // `kind` opened to a string (#2401): the vocabulary is the plane's, which ships separately.
    output: brokerDeadLettersPage.extend({
      available: z.boolean(),
      entries: z.array(brokerDeadLetter.extend({ kind: z.string() })),
    }),
    http: { method: 'GET', path: '/apps/{scopeId}/broker-dead-letters' },
  },
  'dashboard/read-app-broker-queue': {
    summary:
      "What this app's delivery broker still owes each receiver, its pauses, and the oldest waiting messages with their content: owners and admins only",
    input: z.object({
      scopeId: z.string().min(1),
      receiver: z.string().min(1).max(200).optional(),
      limit: z.coerce.number().int().min(1).max(BROKER_QUEUE_MAX).optional(),
    }),
    // `available: false` while the app runs no broker (K-74 is rolled out per tenant). A receiver's
    // `state` and a delivery's `kind` and `wait` opened to strings (#2401): the vocabulary is the
    // plane's, which ships separately.
    output: brokerQueuePage.extend({
      available: z.boolean(),
      receivers: z.array(brokerReceiverQueue.extend({ state: z.string() })),
      deliveries: z.array(brokerQueuedDelivery.extend({ kind: z.string(), wait: z.string() })),
    }),
    http: { method: 'GET', path: '/apps/{scopeId}/broker-queue' },
  },
  'dashboard/resend-app-broker-dead-letter': {
    summary: "Resend one message this app's delivery broker gave up on: it is due again, its attempts afresh",
    input: z.object({ scopeId: z.string().min(1), messageId: z.string().min(1).max(64), receiver: z.string().min(1).max(200).optional() }),
    output: brokerDeadLetterActionAnswer,
    http: { method: 'POST', path: '/apps/{scopeId}/broker-dead-letters/resend' },
  },
  'dashboard/discard-app-broker-dead-letter': {
    summary: "Discard one message this app's delivery broker gave up on: it is not delivered, and its key's later messages move on",
    input: z.object({ scopeId: z.string().min(1), messageId: z.string().min(1).max(64), receiver: z.string().min(1).max(200).optional() }),
    output: brokerDeadLetterActionAnswer,
    http: { method: 'POST', path: '/apps/{scopeId}/broker-dead-letters/discard' },
  },
  'dashboard/resume-app-broker-receiver': {
    summary: "End one receiver's pause now: its next send is the one probe, and a failure pauses it again",
    input: z.object({ scopeId: z.string().min(1), receiver: z.string().min(1).max(200) }),
    output: brokerQueueMoveAnswer,
    http: { method: 'POST', path: '/apps/{scopeId}/broker-queue/resume' },
  },
  'dashboard/send-app-broker-message-now': {
    summary: "Make one waiting message due now instead of at its next retry; it never jumps a message ahead of it on its key",
    input: z.object({ scopeId: z.string().min(1), messageId: z.string().min(1).max(64), receiver: z.string().min(1).max(200).optional() }),
    output: brokerQueueMoveAnswer,
    http: { method: 'POST', path: '/apps/{scopeId}/broker-queue/send-now' },
  },
  'dashboard/query-app-scope': {
    summary: "Run one read-only SQL statement against this app scope",
    input: z.object({ scopeId: z.string().min(1), sql: z.string().min(1).max(10_000) }),
    output: scopeQueryResult,
    http: { method: 'POST', path: '/apps/{scopeId}/query' },
  },
  'dashboard/list-team-audit': {
    summary: "One page of this team's whole admin log, or one app's with `scopeId`, newest first",
    // An empty `scopeId` is no narrowing — the whole log, as the cookie route reads it.
    input: z.object({ scopeId: z.string().optional(), ...pageInput }),
    output: adminLogPageOutput,
    http: { method: 'GET', path: '/audit' },
  },
  'dashboard/list-team-lake-events': {
    summary:
      "One page of this team's events across all its apps from the event lake, newest first. `since` is required, and the window from it may span at most 31 days, ending at `until` or the platform's clock, whichever is earlier: a read without `until` should ask for a little under 31 days, or pin `until` while paging",
    // No tenant field: the team is the one the URL names. `available: false` while the lake is off.
    input: teamLakeEventsInput,
    // `consistency` is the plane's marker (`eventual` today), relayed open (#2401's rule).
    output: lakeEventsPage.extend({ available: z.boolean(), consistency: z.string() }),
    http: { method: 'GET', path: '/lake/events' },
  },
  'dashboard/get-trace': {
    summary:
      "One trace through every hop it has in this team's apps: the request, each app's operation, the calls between apps, the calls each made, the events they emitted and the broker's deliveries, in order, with no payload. `at` is the request's time, which the trace is read around. Each source says whether it was read, and a hop not received yet is listed as awaited",
    // The events come from the lake only for a caller who may read the team's lake events.
    input: z.object({ traceId: traceIdSchema, at: z.string().datetime({ offset: true }) }),
    output: dashboardTraceView,
    http: { method: 'GET', path: '/traces/{traceId}' },
  },
  // D-92 Q3: the team's support grants, each a time-bound read of its traces for one app's developer.
  'dashboard/list-support-grants': {
    summary: "This team's support grants, newest first: each lets one app's developer read the team's traces until it ends",
    input: z.object({ active: z.enum(['true', 'false']).optional() }),
    output: z.object({ entries: z.array(supportGrantEntry) }),
    http: { method: 'GET', path: '/support-grants' },
  },
  'dashboard/give-support-grant': {
    summary: `Give the developer of one of this team's apps a read of the team's traces, from \`readsFrom\` until \`expiresAt\` (at most ${SUPPORT_GRANT_MAX_DAYS} days): owners and admins only`,
    input: z.object({
      vertical: z.string().min(1).max(200),
      readsFrom: z.string().datetime({ offset: true }),
      expiresAt: z.string().datetime({ offset: true }),
      reason: z.string().trim().min(1).max(500),
    }),
    output: supportGrantEntry,
    http: { method: 'POST', path: '/support-grants' },
  },
  'dashboard/revoke-support-grant': {
    summary: "End one of this team's support grants now: owners and admins only",
    input: z.object({ grantId: z.string().min(1).max(64) }),
    output: supportGrantEntry,
    http: { method: 'DELETE', path: '/support-grants/{grantId}' },
  },
  'dashboard/get-support-trace': {
    summary:
      "One trace of another team, read under a support grant that team gave one of this team's apps: only the app's own hops, inside the grant's window, and recorded in that team's admin log",
    input: z.object({
      traceId: traceIdSchema,
      grantorTeamId: z.string().min(1).max(64),
      grantId: z.string().min(1).max(64),
      at: z.string().datetime({ offset: true }),
    }),
    output: z.object({
      grant: z.object({ id: z.string(), tenantId: z.string(), vertical: z.string(), readsFrom: z.string(), expiresAt: z.string() }),
      trace: dashboardTraceView,
    }),
    http: { method: 'GET', path: '/support-traces/{traceId}' },
  },
  'dashboard/fleet-health': {
    summary: "Every app of this team with its health verdict, worst first",
    output: z.object({ rows: z.array(z.object({
      scopeId: z.string(), name: z.string(), vertical: z.string(),
      // Derived here (`fleet-health.ts`), from the reads below, never relayed from the plane.
      state: z.enum(['failing', 'stale', 'silent', 'unknown', 'ok']),
      reason: z.string(), failures: z.number(), sweepFailures: z.number(), stale: z.number(),
      lastSweepAt: z.string().nullable(),
      // #3462: a setting the app cannot run without and does not have, beside the verdict.
      setup: z.object({ setting: z.enum(['sign-in']), reason: z.string(), remedy: z.string() }).nullable(),
      // D-84: the app this one is a plugin of, which the list shows it under.
      hostScopeId: z.string().nullable(),
    })) }),
    http: { method: 'GET', path: '/fleet-health' },
  },
  'dashboard/identity-mirror': {
    summary: "Whether this team's identity links in the dashboard and the shared directory agree",
    output: z.object({
      tenant: z.string(), inSync: z.boolean(),
      counts: z.object({ local: z.number(), shared: z.number(), missing: z.number(), extra: z.number(), conflicting: z.number() }),
      missing: z.array(mirroredIdentityLink), extra: z.array(mirroredIdentityLink),
      conflicting: z.array(z.object({ local: mirroredIdentityLink, shared: mirroredIdentityLink })),
    }),
    http: { method: 'GET', path: '/identity-mirror' },
  },

  // -- app peer access and cross-vertical edges (#2170) ----------------------
  // Each write checks `dashboard:provision-app` in the path team's dashboard scope.
  'dashboard/app-peers': {
    summary: "What this app calls and which of this team's apps may call it",
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.object({
      declares: z.array(z.string()).nullable(), calls: z.array(declaredPeerCall),
      bindingChoices: z.array(z.object({
        vertical: z.string(), boundScopeId: z.string().nullable(), invalidated: z.boolean(),
        candidates: z.array(z.object({ scopeId: z.string(), name: z.string() })),
      })),
      callers: z.array(peerGrantsStatusEntry.extend({ calls: z.string() })).nullable(), callersError: z.string().nullable(),
    }),
    http: { method: 'GET', path: '/apps/{scopeId}/peers' },
  },
  'dashboard/switch-app-peer': {
    summary: "Switch one peer's access to this app on or off",
    input: z.object({ scopeId: z.string().min(1), vertical: z.string().min(1), to: z.enum(['on', 'off']), reason: z.string().trim().min(1).max(500) }),
    output: peerSwitchResult.extend({ calls: z.string() }),
    http: { method: 'POST', path: '/apps/{scopeId}/peers/switch' },
  },
  'dashboard/set-app-peer-binding': {
    summary: 'Choose or clear the instance this app calls for one peer vertical',
    input: z.object({ scopeId: z.string().min(1), vertical: z.string().min(1), targetScopeId: z.string().nullable() }).strict(),
    output: z.object({ changed: z.boolean(), previous: z.string().nullable(), operationId: z.string(), auditWarning: z.string().optional() }),
    http: { method: 'PUT', path: '/apps/{scopeId}/peers/binding' },
  },
  'dashboard/app-edges': {
    summary: "The event edges into and out of this app",
    input: z.object({ scopeId: z.string().min(1) }),
    output: edgeHealthReport.extend({ edges: z.array(edgeHealthOut) }),
    http: { method: 'GET', path: '/apps/{scopeId}/edges' },
  },
  'dashboard/move-app-edge': {
    summary: "Replay or skip one event edge into this app",
    // The handler applies `importCursorMove` after the acknowledgement's fixed refusal sentence.
    input: z.object({
      scopeId: z.string().min(1), mode: z.enum(['replay', 'skip']), from: z.string().min(1),
      after: z.string().nullable().optional(), through: z.string().optional(),
      acknowledge: z.string().optional(), reason: z.string().trim().min(1).max(500),
    }),
    output: importCursorMoved.extend({ mode: z.string() }),
    http: { method: 'POST', path: '/apps/{scopeId}/edges/move' },
  },
  'dashboard/app-scopes': {
    summary: "The browsable scopes of this app's vertical",
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.array(z.object({ scopeId: z.string(), name: z.string(), status: z.string(), isDefault: z.boolean() })),
    http: { method: 'GET', path: '/apps/{scopeId}/scopes' },
  },

  // -- plugins built in the studio that wait for this team's owner (D-94) -----
  'dashboard/list-studio-approvals': {
    summary: "The plugins built in the studio for this team's apps that need an entitlement the team does not have (owner)",
    output: z.array(studioApproval),
    http: { method: 'GET', path: '/studio-approvals' },
  },
  'dashboard/approve-studio-plugin': {
    summary: 'Add the entitlements a plugin built in the studio needs, as they were shown (owner; 409 when they changed). Installs nothing',
    input: z.object({ vertical: z.string().min(1), entitlements: z.array(z.string().min(1)).min(1) }),
    output: z.object({ approved: z.array(z.string()) }),
    http: { method: 'POST', path: '/studio-approvals' },
  },

  // -- apps: the lifecycle writes (#2170) -------------------------------------
  // Each is gated in the dashboard scope by `dashboard:provision-app` (the operations the
  // provisioning helpers invoke), exactly as the cookie routes they replace were.
  'dashboard/install-app': {
    summary: 'Install a vertical into this team as a new app',
    input: installAppInput,
    output: appRow,
    http: { method: 'POST', path: '/apps' },
    status: 201,
  },
  'dashboard/remove-app': {
    summary: "Delete one of this team's apps: deprovision its scope and take its hostname offline. A plugin's is refused (412, `plugin_export_not_offered`) unless `exportOffered` says the export was offered first",
    // `id` is the app's row id (`appRow.id`), as the cookie route took it — not its scope id.
    // `exportOffered` (D-84, plugin-listing.md §7): the admin's confirmation that the app export was offered
    // before this retire. A plugin's data is deleted with its scope, so only a plugin's delete asks for it; an
    // ordinary app's ignores it.
    input: z.object({ id: z.string().min(1), exportOffered: z.enum(['true', 'false']).optional() }),
    // A declared route owes an output; the cookie route's empty 204 becomes this 200.
    // `dataKept`: the data is not wiped — why, and what to do. The app may still be listed: while a large app's
    // copy is being made, or after a refused wipe, its record goes only after the wipe.
    // `dataLeft` (#5537): the delete went on, but some stored data could not be deleted and is recorded.
    // `releasedAddresses` (#5796): the kept addresses this delete released to stay within the team's limit.
    output: z.object({ removed: z.literal(true), dataKept: z.string().optional(), dataLeft: z.literal(true).optional(), releasedAddresses: z.array(z.string()).optional() }),
    http: { method: 'DELETE', path: '/apps/{id}' },
  },
  'dashboard/retry-app': {
    summary: 'Re-provision a failed app under a fresh scope (409 unless it failed)',
    // Both choices as the install takes them: the failed attempt's are not kept, and a retry whose
    // contract uses cannot be bound is refused (409) with the failed app left as it is.
    input: z.object({ scopeId: z.string().min(1), peopleMaster: z.string().min(1).optional(), contracts: contractChoice.optional() }),
    output: appRow,
    http: { method: 'POST', path: '/apps/{scopeId}/retry' },
    status: 201,
  },
  'dashboard/resume-app': {
    summary: 'Finish the install of an app stuck provisioning, in place (409 unless it is)',
    // `peopleMaster`: as the install takes it (K-63), for an app that takes its people from another.
    input: z.object({ scopeId: z.string().min(1), peopleMaster: z.string().min(1).optional(), contracts: contractChoice.optional() }),
    output: appRow,
    http: { method: 'POST', path: '/apps/{scopeId}/resume' },
  },

  // -- app version and data lifecycle (#2170) -------------------------------
  'dashboard/update-installed-app': {
    summary: 'Move this app to the current prod version of its vertical',
    input: z.object({ scopeId: z.string().min(1), snapshot: z.boolean().optional(), acknowledge: bindAcknowledgement.optional() }),
    output: z.object({ updated: z.boolean(), version: z.string().nullable(), previousVersion: z.string().nullable() }),
    http: { method: 'POST', path: '/apps/{scopeId}/update' },
  },
  'dashboard/bind-installed-app': {
    summary: 'Pin this app to a specific admitted vertical version',
    input: z.object({ scopeId: z.string().min(1), versionId: z.string().min(1), snapshot: z.boolean().optional(), acknowledge: bindAcknowledgement.optional() }),
    output: z.object({ bound: z.literal(true) }),
    http: { method: 'POST', path: '/apps/{scopeId}/bind' },
  },
  'dashboard/list-app-bookmarks': {
    summary: 'The pre-migration rewind points for this app',
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.array(z.object({ bookmark: z.string(), takenAt: z.string(), pending: z.array(z.string()) })),
    http: { method: 'GET', path: '/apps/{scopeId}/bookmarks' },
  },
  'dashboard/list-app-migrations': {
    summary: 'The schema migrations this app has applied',
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.object({ available: z.boolean(), migrations: z.array(z.object({
      moduleId: z.string(), version: z.string(), appliedAt: z.string().nullable(),
      durationMs: z.number().nullable(), rowsChanged: z.number().nullable(),
    })) }),
    http: { method: 'GET', path: '/apps/{scopeId}/migrations' },
  },
  'dashboard/get-app-release-comparison': {
    summary: 'Compare this app’s running version with the current prod version',
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.object({
      running: appReleaseSide.nullable(),
      update: appReleaseSide.nullable(),
      metricsAvailable: z.boolean(), owned: z.boolean(),
    }),
    http: { method: 'GET', path: '/apps/{scopeId}/release-comparison' },
  },
  // K-65 (#3539 part 3): what an install is told about its app's releases, and its move to a newer major.
  'dashboard/get-app-release-notice': {
    summary: 'What this app runs, the update it was given within its major with its badge and date, and a newer major it may move to',
    input: z.object({ scopeId: z.string().min(1) }),
    output: appReleaseNoticeView,
    http: { method: 'GET', path: '/apps/{scopeId}/release-notice' },
  },
  'dashboard/get-app-move-review': {
    summary: 'The install review of the newer major this app may move to, shown again before the move',
    input: z.object({ scopeId: z.string().min(1) }),
    output: installReviewView,
    http: { method: 'GET', path: '/apps/{scopeId}/move-review' },
  },
  'dashboard/move-installed-app-major': {
    summary: 'Move this app to the newest major of its vertical, copying its data there (a snapshot is kept on the old one)',
    // The review the team was shown: the move binds that version and no other (D-84, #3614).
    input: z.object({
      scopeId: z.string().min(1), major: z.number().int().nonnegative(), acknowledge: bindAcknowledgement.optional(),
      review: z.object({ versionId: z.string().min(1), digest: z.string().min(1) }),
    }),
    output: z.object({ major: z.number(), version: z.string().nullable(), snapshot: z.string().nullable(), alreadyOnMajor: z.boolean() }),
    http: { method: 'POST', path: '/apps/{scopeId}/move-major' },
  },
  // -- app version reads: what the app runs, and what it declares ----------
  'dashboard/get-app-deployments': {
    summary: "One page of this app's vertical versions, its channels, and the version the app runs",
    input: z.object({ scopeId: z.string().min(1), ...pageInput }),
    output: appDeploymentsView,
    http: { method: 'GET', path: '/apps/{scopeId}/deployments' },
  },
  'dashboard/get-app-version-assets': {
    summary: 'The static files one version of this app ships',
    input: z.object({ scopeId: z.string().min(1), versionId: z.string().min(1) }),
    output: z.object({ assets: planeDocument }),
    http: { method: 'GET', path: '/apps/{scopeId}/deployments/{versionId}/assets' },
  },
  'dashboard/get-app-permissions': {
    summary: 'The permission surface of the version this app runs, and of an available update',
    input: z.object({ scopeId: z.string().min(1) }),
    output: versionPairOf('registry'),
    http: { method: 'GET', path: '/apps/{scopeId}/permissions' },
  },
  'dashboard/get-app-model': {
    summary: 'The entity model of the version this app scope runs, and of an available update',
    input: z.object({ scopeId: z.string().min(1) }),
    output: versionPairOf('model'),
    http: { method: 'GET', path: '/apps/{scopeId}/model' },
  },
  'dashboard/get-app-process-map': {
    summary: "One app's process map: a declared lifecycle replayed over a period and the one before",
    // `period` is judged by the handler, which answers an unknown one with the 400 it always has.
    input: z.object({ scopeId: z.string().min(1), period: z.string().optional(), entity: z.string().optional() }),
    output: processMapView,
    http: { method: 'GET', path: '/apps/{scopeId}/processes' },
  },
  'dashboard/get-app-schedules': {
    summary: 'Schedule and freshness health for the version this app runs',
    input: z.object({ scopeId: z.string().min(1) }),
    output: appSchedulesView,
    http: { method: 'GET', path: '/apps/{scopeId}/schedules' },
  },
  'dashboard/rewind-app': {
    summary: 'Rewind this app to a pre-migration bookmark',
    input: z.object({ scopeId: z.string().min(1), bookmark: z.string().min(1) }),
    output: z.object({ rewindingTo: z.string() }),
    http: { method: 'POST', path: '/apps/{scopeId}/rewind' },
  },
  'dashboard/export-installed-app': {
    summary: 'Export this app’s data as a dump',
    input: z.object({ scopeId: z.string().min(1) }),
    // The dump as JSON: a parse that read its cells back would answer them untagged.
    output: scopeDumpJson.extend({ masked: z.boolean() }),
    http: { method: 'GET', path: '/apps/{scopeId}/export' },
  },
  'dashboard/subject-access': {
    summary: 'Download everything this app holds about one person, to answer their access request',
    input: subjectAccessBody.extend({ scopeId: z.string().min(1), subjectId: z.string().min(1) }),
    // The plane's package and receipt, held open (#2401): their literals are the plane's vocabulary.
    output: z.object({
      package: z.object({ kind: z.string() }).passthrough(),
      receipt: z.object({ subjectId: z.string(), reference: z.string(), generatedAt: z.string() }).passthrough(),
      html: z.string(),
    }),
    http: { method: 'POST', path: '/apps/{scopeId}/subjects/{subjectId}/access' },
  },
  'dashboard/restore-installed-app': {
    summary: 'Replace this app’s data from an uploaded dump after making a safety copy',
    input: scopeDump.pick({ tables: true, stores: true }).extend({
      scopeId: z.string().min(1), tables: scopeDump.shape.tables.min(1), sourceScopeId: z.unknown().optional(),
      masked: z.unknown().optional(),
    }),
    // What the app held that the load did not put back, as the load records it: a file that names none
    // of the app's indexes, triggers and views loads without them.
    output: z.object({ restored: z.string(), tables: z.number().int(), safetyCopyId: z.string(), notPutBack: z.array(z.string()).optional() }),
    http: { method: 'POST', path: '/apps/{scopeId}/restore' },
  },

  // -- app owner, members and identity (#2170) -------------------------------
  'dashboard/app-owner-seat': {
    summary: "The owner seat of one of this team's app scopes",
    input: z.object({ scopeId: z.string().min(1) }),
    // #2401: `peopleChoice` is the plane's vocabulary (K-63), so a string here; the page reads unknown values as a choice owed.
    // `addressReserved` is the vertical's literal `true`, relayed by the plane, so a boolean here (#3723).
    output: ownerSeat.extend({ state: z.string(), peopleChoice: z.string().optional(), addressReserved: z.boolean().optional() }),
    http: { method: 'GET', path: '/apps/{scopeId}/owner-seat' },
  },
  'dashboard/app-owner-claim': {
    summary: "Mint a one-time claim link for an unclaimed app owner seat",
    input: z.object({ scopeId: z.string().min(1) }),
    output: ownerClaimLink,
    http: { method: 'POST', path: '/apps/{scopeId}/owner-claim' },
    status: 201,
  },
  'dashboard/app-members': {
    summary: "The members, roles and open invites in one app scope",
    input: z.object({ scopeId: z.string().min(1) }),
    output: scopeMembers.extend({ invites: z.array(scopeMemberInvite.extend({
      link: z.object({ state: z.string(), reason: z.string().nullable() }).nullable().optional(),
    })) }),
    http: { method: 'GET', path: '/apps/{scopeId}/members' },
  },
  'dashboard/app-invite-member': {
    summary: "Invite a person into an app as the signed-in caller",
    input: z.object({ scopeId: z.string().min(1), ...memberInviteInput.shape }).strict(),
    output: memberInviteLink.extend({ operationId: z.string().optional(), auditWarning: z.string().optional() }),
    http: { method: 'POST', path: '/apps/{scopeId}/members' },
    status: 201,
  },
  'dashboard/app-change-member-role': {
    summary: "Change an app member's role as the signed-in caller",
    input: z.object({ scopeId: z.string().min(1), principal: z.string(), ...memberRoleInput.shape }).strict(),
    output: z.object({ principal: z.string(), from: z.string(), to: z.string(), operationId: z.string().optional(), auditWarning: z.string().optional() }),
    http: { method: 'POST', path: '/apps/{scopeId}/members/{principal}/role' },
  },
  'dashboard/app-remove-member': {
    summary: 'Remove an app member as the signed-in caller',
    input: z.object({ scopeId: z.string().min(1), principal: z.string() }),
    output: memberRemoval.extend({ operationId: z.string().optional(), auditWarning: z.string().optional() }),
    http: { method: 'POST', path: '/apps/{scopeId}/members/{principal}/remove' },
  },
  'dashboard/get-app-auth': {
    summary: "One app's stored identity choice with its write-only secret redacted and its callback URL",
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.object({ auth: z.object({
      mode: z.literal('oidc'), issuer: z.string(), clientId: z.string(), audience: z.string().nullable(),
      hasClientSecret: z.boolean(), updatedAt: z.string(),
    }).nullable(), callbackUrl: z.string().nullable() }),
    http: { method: 'GET', path: '/apps/{scopeId}/auth' },
  },
  'dashboard/set-app-auth': {
    summary: "Save one app's identity choice and attempt live delivery",
    input: z.object({ scopeId: z.string().min(1), choice: appAuthChoiceBody }),
    output: z.object({ delivered: z.boolean(), note: z.string().optional() }),
    http: { method: 'PUT', path: '/apps/{scopeId}/auth' },
  },

  'dashboard/get-app-outside-clients': {
    summary: "The outside apps this team lets reach one of its apps' API (#4395)",
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.object({ clientIds: z.array(z.string()), updatedAt: z.string().nullable() }),
    http: { method: 'GET', path: '/apps/{scopeId}/outside-clients' },
  },
  'dashboard/set-app-outside-clients': {
    summary: "Save the outside apps that may reach one of this team's apps' API, and deliver the list to its auth-server",
    input: z.object({ scopeId: z.string().min(1), clientIds: z.array(z.string()).max(64) }),
    output: z.object({
      clientIds: z.array(z.string()), updatedAt: z.string().nullable(), delivered: z.boolean(), note: z.string().optional(),
    }),
    http: { method: 'PUT', path: '/apps/{scopeId}/outside-clients' },
  },

  // -- app previews (#2170) --------------------------------------------------
  'dashboard/list-app-snapshots': {
    summary: "The archive forks of one of this team's apps, newest first",
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.array(z.object({
      id: z.string(), kind: z.string(), forkedFrom: z.string().nullable(),
      forkedAt: z.string().nullable(), expiresAt: z.string().nullable(),
      verticalVersionId: z.string().nullable(), createdAt: z.string(), url: z.string().nullable().optional(),
    })),
    http: { method: 'GET', path: '/apps/{scopeId}/snapshots' },
  },
  'dashboard/create-app-snapshot': {
    summary: "Create an archive fork of this app's data, with optional expiry",
    input: z.object({ scopeId: z.string().min(1), ttlDays: z.number().int().positive().max(365).optional() }),
    output: z.object({ id: z.string(), expiresAt: z.string().nullable(), url: z.string().nullable() }),
    http: { method: 'POST', path: '/apps/{scopeId}/snapshots' },
    status: 201,
  },
  'dashboard/delete-app-snapshot': {
    summary: 'Delete one archive fork belonging to this app',
    input: z.object({ scopeId: z.string().min(1), snapshotId: z.string().min(1) }),
    output: z.object({ deleted: z.string() }),
    http: { method: 'DELETE', path: '/apps/{scopeId}/snapshots/{snapshotId}' },
  },

  // -- app environment (#2170) ----------------------------------------------
  'dashboard/get-app-env': {
    summary: "One app's declared environment and its stored values; secrets are write-only",
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.object({
      spec: z.array(envSpecRow),
      values: z.array(z.object({
        key: z.string(),
        isSecret: z.boolean(),
        hasValue: z.boolean(),
        value: z.string().nullable(),
        updatedAt: z.string(),
      })),
      modelCatalog: z.array(modelCatalogOption),
    }),
    http: { method: 'GET', path: '/apps/{scopeId}/env' },
  },
  'dashboard/set-app-env': {
    summary: "Save one app's environment and try to deliver it to the running app",
    input: z.object({
      scopeId: z.string().min(1),
      entries: z.array(z.object({ key: z.string(), value: z.string(), secret: z.boolean().optional() })).optional(),
    }),
    output: z.object({ saved: z.number().int().nonnegative(), delivered: z.boolean(), note: z.string().optional() }),
    http: { method: 'PUT', path: '/apps/{scopeId}/env' },
  },
  'dashboard/delete-app-env': {
    summary: "Remove one stored environment value from this app and from the running app",
    input: z.object({ scopeId: z.string().min(1), key: z.string().min(1) }),
    output: z.object({ deleted: z.string(), removedFromApp: z.boolean(), note: z.string().optional() }),
    http: { method: 'DELETE', path: '/apps/{scopeId}/env/{key}' },
  },

  // -- app integrations (#2170) ----------------------------------------------
  'dashboard/get-app-integrations': {
    summary: "One app's declared providers and live connection metadata",
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.object({ providers: z.array(integrationProviderForm.extend({
      required: z.boolean(),
      connection: integrationConnection.nullable(), connections: z.array(integrationConnection),
      // #3221: for a payment provider, the connection this app's checkouts go through; null when none
      // is, or several are and a choice is owed. Absent when the plane could not say.
      paysThrough: z.object({ chosen: z.string().nullable(), bound: z.array(z.string()) }).optional(),
      // #4315: present for a provider the app connects from inside, per scope.
      perSpace: integrationPerSpace.optional(),
    })), syncCheckFailed: z.boolean().optional() }),
    http: { method: 'GET', path: '/apps/{scopeId}/integrations' },
  },
  'dashboard/choose-app-connection': {
    summary: "Choose which of the team's connections one app's checkouts go through (#3221); the others come off the app",
    input: z.object({ scopeId: z.string().min(1), provider: z.string().min(1), connectionId: z.string().min(1) }),
    output: z.object({ chosen: z.string().nullable(), bound: z.array(z.string()) }),
    http: { method: 'PUT', path: '/apps/{scopeId}/integrations/{provider}/connections/{connectionId}/chosen' },
  },
  // -- an app's mail-in address (#2611) --------------------------------------
  'dashboard/get-app-mail-in': {
    summary: "One app's mail-in address, the landing its vertical declares, and whether the platform receives mail",
    input: z.object({ scopeId: z.string().min(1) }),
    output: mailInStanding,
    http: { method: 'GET', path: '/apps/{scopeId}/mail-in' },
  },
  'dashboard/set-app-mail-in': {
    summary: "Request, rotate or revoke one app's mail-in address; an allowlist replaces the address's senders",
    input: z.object({
      scopeId: z.string().min(1),
      action: z.enum(['request', 'rotate', 'revoke']),
      allowlist: z.array(mailInAllowEntry).max(MAIL_IN_MAX_ALLOWLIST).optional(),
    }),
    output: z.object({ address: mailInAddress.nullable() }),
    http: { method: 'POST', path: '/apps/{scopeId}/mail-in' },
  },
  'dashboard/list-team-integrations': {
    summary: "Every first-party provider with this team's connections and the team's apps that can connect it",
    output: z.object({ providers: z.array(integrationProviderForm.extend({
      connections: z.array(integrationConnection.extend({
        vertical: z.string(),
        // `hostname`: the app's own address, where a person goes to connect a lapsed connection again (#4806).
        apps: z.array(z.object({ scopeId: z.string(), name: z.string(), hostname: z.string().nullable() })),
        sweepRuns: z.array(integrationSweepRun),
      })),
      connectTargets: z.array(z.object({ scopeId: z.string(), name: z.string(), vertical: z.string(), connected: z.boolean() })),
      // #4315 (rfc §25): the connector takes uploads, so the page offers its folders' list.
      takesUploads: z.boolean().optional(),
    })), syncCheckFailed: z.boolean().optional() }),
    http: { method: 'GET', path: '/integrations' },
  },
  'dashboard/disconnect-team-connection': {
    summary: 'Revoke one addressed live connection the team Integrations page lists, whether or not an app still serves it',
    input: z.object({ connectionId: z.string().min(1) }),
    output: z.object({ disconnected: z.string() }),
    http: { method: 'DELETE', path: '/integrations/connections/{connectionId}' },
  },
  'dashboard/connection-folders': {
    summary: "Which of the team's apps one storage connection is bound into, and whether each may upload, without the folders' names",
    input: z.object({ provider: z.string().min(1), connectionId: z.string().min(1) }),
    // #4315 (rfc §25): `offered` is false where the platform takes no uploads, or the connector declares none. A folder's name and its binding's
    // options are never answered: they come from what the app supplied. `elsewhere` counts folders in scopes this
    // page does not list (previews, forks, other spaces); `beyond` those past the 200 the control plane answers.
    output: z.object({
      offered: z.boolean(),
      folders: z.array(z.object({ scopeId: z.string(), name: z.string(), mode: z.string(), setAt: z.string().nullable(), boundAt: z.string() })),
      elsewhere: z.number(),
      beyond: z.number(),
    }),
    http: { method: 'GET', path: '/integrations/{provider}/connections/{connectionId}/folders' },
  },
  'dashboard/connection-shares': {
    summary: "The apps one of the team's connections is shared with, and, to the person who connected it, the apps it could be shared with",
    input: z.object({ connectionId: z.string().min(1) }),
    output: connectionShareView,
    http: { method: 'GET', path: '/integrations/connections/{connectionId}/shares' },
  },
  'dashboard/connection-webhook-address': {
    summary: "The address to give the provider of one of the team's connections for its webhook; null when the connection takes none",
    input: z.object({ connectionId: z.string().min(1) }),
    output: z.object({ address: z.string().nullable() }),
    http: { method: 'GET', path: '/integrations/connections/{connectionId}/webhook-address' },
  },
  'dashboard/reconnect-connection': {
    summary: "Start the sign-in again for an app connector's connection whose sign-in has ended; it renews that connection, with the same account only",
    input: z.object({ connectionId: z.string().min(1), returnPath: dashboardReturnPath }),
    output: z.object({ url: z.string() }),
    http: { method: 'POST', path: '/integrations/connections/{connectionId}/reconnect' },
  },
  'dashboard/share-connection': {
    summary: "Let one more app use the team's connection; only the person who connected it may",
    input: z.object({ connectionId: z.string().min(1), scopeId: z.string().min(1) }),
    output: connectionShareView,
    http: { method: 'PUT', path: '/integrations/connections/{connectionId}/shares/{scopeId}' },
  },
  'dashboard/unshare-connection': {
    summary: "End one app's use of the team's connection at once; what it already landed stays",
    input: z.object({ connectionId: z.string().min(1), scopeId: z.string().min(1) }),
    output: connectionShareView,
    http: { method: 'DELETE', path: '/integrations/connections/{connectionId}/shares/{scopeId}' },
  },
  'dashboard/connect-app-integration': {
    summary: 'Connect or rotate one provider credential for an app',
    input: z.object({
      scopeId: z.string().min(1), provider: z.string().min(1),
      secret: z.record(z.string(), z.string()).optional(), label: z.string().optional(),
    }),
    output: z.object({ connectionId: z.string(), created: z.boolean(), probe: integrationProbeBody.optional() }),
    http: { method: 'POST', path: '/apps/{scopeId}/integrations/{provider}' },
  },
  'dashboard/disconnect-app-integration': {
    summary: 'Revoke the sole live connection for an app provider',
    input: z.object({ scopeId: z.string().min(1), provider: z.string().min(1) }),
    output: z.object({ disconnected: z.string() }),
    http: { method: 'DELETE', path: '/apps/{scopeId}/integrations/{provider}' },
  },
  'dashboard/disconnect-app-connection': {
    summary: 'Revoke one addressed live connection for an app provider',
    input: z.object({ scopeId: z.string().min(1), provider: z.string().min(1), connectionId: z.string().min(1) }),
    output: z.object({ disconnected: z.string() }),
    http: { method: 'DELETE', path: '/apps/{scopeId}/integrations/{provider}/connections/{connectionId}' },
  },
  'dashboard/remove-app-connection': {
    summary: "Take this app off one of the team's connections; the connection, its other apps and what this app received stay",
    input: z.object({ scopeId: z.string().min(1), provider: z.string().min(1), connectionId: z.string().min(1) }),
    output: z.object({ removed: z.string() }),
    http: { method: 'DELETE', path: '/apps/{scopeId}/integrations/{provider}/connections/{connectionId}/binding' },
  },
  'dashboard/set-app-connection-upload-mode': {
    summary: "Choose whether this app may only read the connection's bound folder, or may also upload to it",
    input: z.object({ scopeId: z.string().min(1), provider: z.string().min(1), connectionId: z.string().min(1), mode: z.enum(['read', 'read-write']) }),
    output: z.object({
      mode: z.string(), conditionalCreate: z.boolean(), folder: z.string(), holderOnly: z.boolean(), mayAllowUploads: z.boolean(),
      setAt: z.string().nullable(), changed: z.boolean(),
    }),
    http: { method: 'PUT', path: '/apps/{scopeId}/integrations/{provider}/connections/{connectionId}/upload-mode' },
  },
  'dashboard/verify-app-integration': {
    summary: 'Verify the current connection against its provider',
    input: z.object({ scopeId: z.string().min(1), provider: z.string().min(1) }),
    output: integrationProbe,
    http: { method: 'POST', path: '/apps/{scopeId}/integrations/{provider}/verify' },
  },
  'dashboard/verify-app-connection': {
    summary: 'Verify one addressed connection against its provider',
    input: z.object({ scopeId: z.string().min(1), provider: z.string().min(1), connectionId: z.string().min(1) }),
    output: integrationProbe,
    http: { method: 'POST', path: '/apps/{scopeId}/integrations/{provider}/connections/{connectionId}/verify' },
  },
  'dashboard/send-test-app-connection': {
    summary: "Send a test message from one of a mail connection's sender addresses to the signed-in person",
    input: z.object({
      scopeId: z.string().min(1), provider: z.string().min(1), connectionId: z.string().min(1), from: z.string().min(1),
    }),
    output: connectionSendTestResult,
    http: { method: 'POST', path: '/apps/{scopeId}/integrations/{provider}/connections/{connectionId}/send-test' },
  },
  'dashboard/get-app-integration-activity': {
    summary: 'Read the current connection activity and masked credential fields',
    input: z.object({ scopeId: z.string().min(1), provider: z.string().min(1), live: z.string().optional(), source: z.string().optional() }),
    output: integrationActivity,
    http: { method: 'GET', path: '/apps/{scopeId}/integrations/{provider}/activity' },
  },
  'dashboard/get-app-connection-activity': {
    summary: 'Read one addressed connection activity and masked credential fields',
    input: z.object({ scopeId: z.string().min(1), provider: z.string().min(1), connectionId: z.string().min(1), live: z.string().optional(), source: z.string().optional() }),
    output: integrationActivity,
    http: { method: 'GET', path: '/apps/{scopeId}/integrations/{provider}/connections/{connectionId}/activity' },
  },
  'dashboard/mint-app-connect-link': {
    summary: "Mint a single-use consent link for one app's redirect-flow provider",
    input: z.object({
      scopeId: z.string().min(1), provider: z.string().min(1),
      ttlMs: z.number().int().positive().max(CONNECT_LINK_MAX_TTL_MS).optional(),
    }),
    output: appConnectLink.extend({ url: z.string() }),
    http: { method: 'POST', path: '/apps/{scopeId}/integrations/{provider}/connect-links' },
    status: 201,
  },
  'dashboard/list-app-connect-links': {
    summary: "The outstanding connect links for one app and provider: the dashboard's own and those the app mailed",
    input: z.object({ scopeId: z.string().min(1), provider: z.string().min(1) }),
    output: z.object({ links: z.array(appConnectLink.extend({ source: z.enum(['dashboard', 'app']) })) }),
    http: { method: 'GET', path: '/apps/{scopeId}/integrations/{provider}/connect-links' },
  },
  'dashboard/revoke-app-connect-link': {
    summary: 'Revoke one outstanding connect link of an app; its URL stops working',
    input: z.object({ scopeId: z.string().min(1), provider: z.string().min(1), linkId: z.string().min(1) }),
    // A declared route owes an output; the cookie route's empty 204 becomes this 200.
    output: z.object({ revoked: z.string() }),
    http: { method: 'DELETE', path: '/apps/{scopeId}/integrations/{provider}/connect-links/{linkId}' },
  },

  // -- domains (#2170) --------------------------------------------------------
  // The team's custom domains (§4.7). The control plane narrows each call to the team; the
  // cookie routes these replace asked nothing more of the dashboard scope, and neither do these.
  'dashboard/list-domains': {
    summary: "One page of this team's custom domains (the platform default each app rides is not listed)",
    input: z.object(pageInput),
    output: pageOutput(domainRow),
    http: { method: 'GET', path: '/domains' },
  },
  'dashboard/list-kept-domains': {
    summary: "One page of the platform addresses this team's archived apps keep: only this team can use them again",
    input: z.object(pageInput),
    output: pageOutput(keptDomainRow),
    http: { method: 'GET', path: '/domains/kept' },
  },
  'dashboard/get-kept-address-limit': {
    summary: 'How many addresses this team keeps and its limit, and which of them archiving the named apps would release',
    // `archiving`: the apps' scope ids, comma-separated, in the order they would be archived.
    input: z.object({ archiving: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}(,[0-9A-HJKMNP-TV-Z]{26})*$/).optional() }),
    // `releases`: the longest kept first. A forecast: the archive judges again and answers what it released.
    output: z.object({ kept: z.number().int(), limit: z.number().int(), releases: z.array(z.string()) }),
    http: { method: 'GET', path: '/domains/kept/limit' },
  },
  'dashboard/add-domain': {
    summary: "Add a custom domain to one of this team's apps; lands verifying with the DNS records to publish",
    input: z.object({
      hostname: z.string().trim().min(1).max(253),
      appScopeId: z.string().min(1),
      surface: z.string().trim().min(1).default('app'),
    }),
    output: domainBinding,
    http: { method: 'POST', path: '/domains' },
    status: 201,
  },
  'dashboard/verify-domain': {
    summary: "Re-poll a custom domain's issuance (\"check again\")",
    input: z.object({ hostname: z.string().min(1) }),
    output: domainBinding,
    http: { method: 'POST', path: '/domains/{hostname}/verify' },
  },
  'dashboard/remove-domain': {
    summary: "Remove a custom domain: releases the Cloudflare custom hostname and drops the binding",
    input: z.object({ hostname: z.string().min(1) }),
    output: z.object({ deleted: z.string() }),
    http: { method: 'DELETE', path: '/domains/{hostname}' },
  },

  // -- apps: hostnames (#2170) ------------------------------------------------
  // One scope can front more than one app (K-26): the hostname decides the surface. Binding and
  // unbinding are gated in the dashboard scope by `dashboard:provision-app`, as the cookie routes were.
  // D-83 (#3648): the app page's environment switcher. The vertical's owner sees its environments,
  // production first; a team that installed somebody else's listed app sees production alone,
  // its own install, and nothing of the publisher's.
  'dashboard/list-app-environments': {
    summary: "An app's environments, production first: the publisher's named ones only to the team that owns the vertical",
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.array(appEnvironmentRow),
    http: { method: 'GET', path: '/apps/{scopeId}/environments' },
  },
  // #3530: a named environment's own value for one declared setting, saved by the vertical's owner
  // and delivered to the environment at once. Gated like the app's other owner settings (email
  // sender, trace rates): whoever may manage apps, on a vertical this team owns. The plane judges
  // the key against the version the environment serves, seals one it declares secret, and refuses a
  // model setting.
  'dashboard/set-app-environment-setting': {
    summary: "Give a named environment its own value for one declared setting, delivered over production's at once",
    input: z.object({
      scopeId: z.string().min(1),
      name: z.string().min(1),
      key: z.string().min(1),
      value: z.string(),
    }),
    output: z.object({ key: z.string(), changed: z.boolean(), secret: z.boolean().optional(), delivered: z.boolean(), note: z.string().optional() }),
    http: { method: 'PUT', path: '/apps/{scopeId}/environments/{name}/settings/{key}' },
  },
  'dashboard/delete-app-environment-setting': {
    summary: "Stop delivering a named environment's own value for one setting, and take it off the running app: production's value in its place for a key the app carries from production, otherwise removed",
    input: z.object({ scopeId: z.string().min(1), name: z.string().min(1), key: z.string().min(1) }),
    output: z.object({ key: z.string(), changed: z.boolean(), removedFromApp: z.boolean().optional(), fromProduction: z.boolean().optional(), note: z.string().optional() }),
    http: { method: 'DELETE', path: '/apps/{scopeId}/environments/{name}/settings/{key}' },
  },
  // #3530 step 6: the connections a named environment's own scope holds, read-only. Never the team's,
  // which are production's and which an environment never reaches, and never an install's own. Only
  // the team that owns the vertical, as the switcher lists the environments.
  'dashboard/list-app-environment-connections': {
    summary: "A named environment's own connections, which alone it may reach: never the team's, which are production's",
    input: z.object({ scopeId: z.string().min(1), name: z.string().min(1) }),
    output: z.object({
      environment: z.string(),
      /** What the environment may cause outside: with `none`, it reaches none of these either. */
      effects: z.string(),
      connections: z.array(integrationConnection.extend({ provider: z.string(), providerName: z.string() })),
    }),
    http: { method: 'GET', path: '/apps/{scopeId}/environments/{name}/connections' },
  },
  'dashboard/list-app-hostnames': {
    summary: "An app's hostname bindings, the surfaces its vertical declares, and its untouchable default",
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.object({
      bindings: z.array(appHostnameRow),
      surfaces: z.array(declaredSurface),
      defaultHostname: z.string().nullable(),
    }),
    http: { method: 'GET', path: '/apps/{scopeId}/hostnames' },
  },
  'dashboard/add-app-hostname': {
    summary: 'Bind a hostname to a surface of this app: platform-minted (lands active) or a custom domain (lands pending)',
    input: z.object({
      scopeId: z.string().min(1),
      surface: z.string().min(1).max(32),
      domain: z.string().min(1).max(253).optional(),
    }),
    output: appHostnameRow,
    http: { method: 'POST', path: '/apps/{scopeId}/hostnames' },
    status: 201,
  },
  'dashboard/remove-app-hostname': {
    summary: "Unbind one hostname (409 for the app's default hostname)",
    input: z.object({ scopeId: z.string().min(1), hostname: z.string().min(1) }),
    output: z.object({ deleted: z.string() }),
    http: { method: 'DELETE', path: '/apps/{scopeId}/hostnames/{hostname}' },
  },

  // -- the team itself (#4599) ------------------------------------------------
  // Any member may read it, as `/api/me` shows every member their teams: the CLI's sign-in
  // reads it to print the segment the team's pages are addressed by (`/<slug>/apps/…`).
  'dashboard/get-team': {
    summary: "This team's id, name and the slug its dashboard pages are addressed by",
    input: z.object({}),
    output: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
    http: { method: 'GET', path: '/about' },
  },

  // -- members & invites (#2170) ----------------------------------------------
  // Each invokes the dashboard-scope operation the cookie route invoked, as the caller, so the
  // checks are that operation's: the roster read is `dashboard:read`; inviting, re-sending,
  // copying a link and withdrawing need `dashboard:manage-members` plus, where a role is
  // granted, every permission that role carries (§5.1); removing needs manage-members and the
  // removed member's role; the owner cannot be removed.
  'dashboard/list-members': {
    summary: "One page of this team's roster (active members and outstanding invites), newest first",
    input: z.object(pageInput),
    output: pageOutput(memberRow),
    http: { method: 'GET', path: '/members' },
  },
  'dashboard/invite-member': {
    summary: 'Invite someone at a role; emails them and answers the shareable accept link',
    input: z.object({ email: z.string().trim().min(1), roleKey: inviteRole }),
    output: sentInvite,
    http: { method: 'POST', path: '/members/invites' },
    status: 201,
  },
  'dashboard/resend-invite': {
    summary: "Re-send a pending invite's email (a lapsed invitation is renewed); 404 when there is no such pending invite",
    input: z.object({ invitationId: z.string().min(1) }),
    output: sentInvite,
    http: { method: 'POST', path: '/members/invites/{invitationId}/resend' },
  },
  'dashboard/invite-link': {
    summary: "A pending invite's accept link and deadline, to copy; sends no email, and a lapsed invite is a 409",
    input: z.object({ invitationId: z.string().min(1) }),
    output: z.object({ invitationId: z.string(), acceptUrl: z.string(), expiresAt: z.string() }),
    http: { method: 'POST', path: '/members/invites/{invitationId}/link' },
  },
  'dashboard/revoke-invite': {
    summary: 'Withdraw a pending invite',
    input: z.object({ invitationId: z.string().min(1) }),
    // A declared route owes an output; the cookie route's empty 204 becomes this 200.
    output: z.object({ revoked: z.literal(true) }),
    http: { method: 'DELETE', path: '/members/invites/{invitationId}' },
  },
  'dashboard/remove-member': {
    summary: 'Remove a member: their role is taken away and their login leaves the team (409 when the removal is refused)',
    input: z.object({ memberId: z.string().min(1) }),
    // `pending` is the cookie route's 202: the removal is committed and the retry backstop
    // owns taking the role away. One declared status, so it moves into the body. `removed` is
    // false when there was no removable member by that id (already gone, or the owner) — the
    // cookie route's 204 for that no-op said nothing at all.
    output: z.object({ removed: z.boolean(), pending: z.boolean() }),
    http: { method: 'DELETE', path: '/members/{memberId}' },
  },
  'dashboard/leave-team': {
    summary: 'Leave this team: your roster row is revoked and your login detached from it',
    output: z.object({ left: z.literal(true) }),
    http: { method: 'POST', path: '/leave' },
  },

  'dashboard/app-email-sender': {
    summary: 'Read email sending permission for a vertical owned by this team',
    input: z.object({ scopeId: z.string().min(1) }),
    output: z.object({ slug: z.string(), emailSender: z.boolean() }),
    http: { method: 'GET', path: '/apps/{scopeId}/email-sender' },
  },
  'dashboard/set-app-email-sender': {
    summary: 'Enable or disable email sending across all installations of this team’s vertical',
    input: z.object({ scopeId: z.string().min(1), granted: z.boolean() }),
    output: z.object({ slug: z.string(), emailSender: z.boolean() }),
    http: { method: 'POST', path: '/apps/{scopeId}/email-sender' },
  },
  // D-91: which outside hosts one app may call for this team, a list that narrows what its version declares.
  'dashboard/app-egress-policy': {
    summary: "Read this team's own list of the outside hosts one app may call, the hosts the app declares, and whether the list is in effect",
    input: z.object({ scopeId: z.string().min(1) }),
    output: appEgressPolicyView,
    http: { method: 'GET', path: '/apps/{scopeId}/egress-policy' },
  },
  'dashboard/set-app-egress-policy': {
    summary: "Set or clear this team's own list of the outside hosts one app may call; it narrows what the app declares and never widens it",
    input: z.object({ scopeId: z.string().min(1), policy: egressTenantPolicySchema.nullable() }),
    output: appEgressPolicyView,
    http: { method: 'PUT', path: '/apps/{scopeId}/egress-policy' },
  },
  'dashboard/app-trace-sampling': {
    summary: 'Read the Workers trace rates of a vertical owned by this team: asked, the platform default, and what its next upload declares',
    input: z.object({ scopeId: z.string().min(1) }),
    output: verticalTraceSamplingReading,
    http: { method: 'GET', path: '/apps/{scopeId}/trace-sampling' },
  },
  'dashboard/set-app-trace-sampling': {
    summary: 'Set the Workers trace rates of this team’s vertical, for its serving script and its previews; applied at the next upload',
    input: z.object({ scopeId: z.string().min(1), serving: z.number().min(0).max(1), previews: z.number().min(0).max(1) }),
    output: verticalTraceSamplingReading,
    http: { method: 'POST', path: '/apps/{scopeId}/trace-sampling' },
  },

  // -- settings danger zone (#2170) ------------------------------------------
  'dashboard/delete-team': {
    summary: 'Delete this team after its owner types its name: deprovision apps, revoke members and tombstone the tenant',
    input: z.object({ confirm: z.string() }),
    output: z.object({ deleted: z.literal(true) }),
    http: { method: 'POST', path: '/delete' },
  },

  // -- observability (#2170) --------------------------------------------------
  // These are the existing read-only plane reads, now resolved from the team in the path.
  // A filter that can name several values is declared as an array and sent once per value.
  'dashboard/observability-metrics': {
    summary: "Metrics for this team's published verticals",
    input: z.object({ hours: z.string().optional(), vertical: z.string().optional() }),
    output: z.array(observabilityRow),
    http: { method: 'GET', path: '/observability/metrics' },
  },
  'dashboard/observability-logs': {
    summary: "Logs for this team's published service versions",
    input: z.object({ service: repeated, hours: z.string().optional(), limit: z.string().optional(), level: z.string().optional(), search: z.string().optional() }),
    output: z.array(observabilityLogEvent),
    http: { method: 'GET', path: '/observability/logs' },
    responseHeaders: [LOGS_INCOMPLETE_HEADER],
  },
  'dashboard/app-observability-metrics': {
    summary: "One installed app's traffic at this team's tenant grain",
    input: z.object({ scopeId: z.string().min(1), hours: z.string().optional(), since: z.string().optional(), until: z.string().optional() }),
    output: z.array(tenantMetricsRow),
    http: { method: 'GET', path: '/apps/{scopeId}/observability/metrics' },
  },
  'dashboard/tenant-metrics-series': {
    summary: "Bucketed traffic for this team's installed apps",
    input: z.object({ scopeId: repeated, hours: z.string().optional(), since: z.string().optional(), until: z.string().optional() }),
    output: z.array(tenantMetricsBucket),
    http: { method: 'GET', path: '/observability/tenant-metrics-series' },
  },
  'dashboard/connector-calls': {
    summary: "Connector calls for this team on Pulse's time axis",
    input: z.object({ hours: z.string().optional(), since: z.string().optional(), until: z.string().optional() }),
    output: connectorCallsView,
    http: { method: 'GET', path: '/observability/connector-calls' },
  },
  'dashboard/public-reads': {
    summary: "This team's public reads per app and host (D-86)",
    input: z.object({ hours: z.string().optional(), since: z.string().optional(), until: z.string().optional() }),
    output: publicReadsView,
    http: { method: 'GET', path: '/observability/public-reads' },
  },
  'dashboard/business-volumes': {
    summary: "Lifecycle move volumes for this team's installed apps",
    input: z.object({ scopeId: repeated, hours: z.string().optional(), since: z.string().optional(), until: z.string().optional() }),
    output: businessVolumesView,
    http: { method: 'GET', path: '/observability/business-volumes' },
  },
  'dashboard/team-traffic': {
    summary: "Zero-filled traffic series for this team's installed apps",
    input: z.object({ scopeId: repeated, hours: z.string().optional(), since: z.string().optional(), until: z.string().optional() }),
    output: teamTrafficSeries,
    http: { method: 'GET', path: '/observability/traffic' },
  },
  'dashboard/app-metrics': {
    summary: "One traffic summary row per installed app for this team's Apps table",
    input: z.object({ hours: z.string().optional() }),
    output: appMetricsView,
    http: { method: 'GET', path: '/observability/app-metrics' },
  },
  'dashboard/app-observability-logs': {
    summary: "Log lines for one of this team's installed apps",
    input: z.object({ scopeId: z.string().min(1), hours: z.string().optional(), limit: z.string().optional(), level: z.string().optional(), search: z.string().optional(), invocationId: z.string().optional(), template: z.string().optional(), operation: repeated, principalKind: repeated, since: z.string().optional(), until: z.string().optional() }),
    output: z.array(observabilityLogEvent),
    http: { method: 'GET', path: '/apps/{scopeId}/observability/logs' },
    responseHeaders: [LOGS_INCOMPLETE_HEADER],
  },
  'dashboard/app-log-volume': {
    summary: "Log-line histogram for one of this team's installed apps: request lines and ctx.log lines",
    input: appLineCountInput,
    output: lineVolumeView,
    http: { method: 'GET', path: '/apps/{scopeId}/observability/logs/volume' },
  },
  'dashboard/app-log-facets': {
    summary: "Log-line facet counts for one of this team's installed apps: request lines and ctx.log lines",
    input: appLineCountInput,
    output: requestFacetsView,
    http: { method: 'GET', path: '/apps/{scopeId}/observability/logs/facets' },
  },
  'dashboard/app-request-volume': {
    summary: "Request histogram for one of this team's installed apps",
    input: appRequestInput,
    output: requestVolumeView,
    http: { method: 'GET', path: '/apps/{scopeId}/observability/requests/volume' },
  },
  'dashboard/app-request-facets': {
    summary: "Request facet counts for one of this team's installed apps",
    input: appRequestInput,
    output: requestFacetsView,
    http: { method: 'GET', path: '/apps/{scopeId}/observability/requests/facets' },
  },
  'dashboard/app-requests': {
    summary: "Request records for one of this team's installed apps",
    input: appRequestInput,
    output: z.array(requestRecordView),
    http: { method: 'GET', path: '/apps/{scopeId}/observability/requests/list' },
  },
  'dashboard/app-log-patterns': {
    summary: "Log templates for one of this team's installed apps",
    input: z.object({ scopeId: z.string().min(1), hours: z.string().optional(), since: z.string().optional(), until: z.string().optional(), level: repeated, operation: repeated, buckets: z.string().optional() }),
    output: logPatternsView,
    http: { method: 'GET', path: '/apps/{scopeId}/observability/log-patterns' },
  },

  // -- install catalog (#2170) ------------------------------------------------
  // The team's half of the New-app picker. The anonymous `/api/catalog` keeps the published
  // builtins; the team's pushed verticals and their installability are read here, for the path's team.
  'dashboard/list-catalog': {
    summary: 'The verticals this team can install: published ones and its own, each saying whether it is installable yet',
    output: z.array(catalogRow),
    http: { method: 'GET', path: '/catalog' },
  },
  // K-63: the install form's choice of master, for an app that takes its people from another and a
  // team with several installs of that app. Resume asks the same question of a stuck install.
  'dashboard/people-master-choices': {
    summary: 'Where a new install of an app would take its people from: the app it names as its master, and this team’s installs of it',
    input: z.object({ verticalSlug: z.string().min(1) }),
    output: peopleMasterChoices,
    http: { method: 'GET', path: '/install/people-master' },
  },
  // App-contracts §5 guard 2: the install form's choice of a plugin's host, or of an install per use.
  'dashboard/contract-choices': {
    summary: 'What a new install of an app would bind its contract uses to: a plugin’s possible hosts, or the installs that fit each use',
    input: z.object({ verticalSlug: z.string().min(1) }),
    output: contractChoices,
    http: { method: 'GET', path: '/install/contracts' },
  },
  // D-84 (#3614): what the version an install would bind asks of the team, shown before installing
  // somebody else's app. It gates nothing: an approved listing is no consent step.
  'dashboard/install-review': {
    summary: 'What a new install of an app would ask of the team: permissions, hosts, connectors, contracts and migrations',
    input: z.object({ verticalSlug: z.string().min(1) }),
    output: installReviewView,
    http: { method: 'GET', path: '/install/review' },
  },
  // The models a `kind: 'model'` setting may hold, for the install form's picker: an app that does
  // not exist yet has no Environment read to carry them (#1054). The same for every team.
  'dashboard/model-catalog': {
    summary: 'The models a model setting may be set to, with their list prices',
    output: z.array(modelCatalogOption),
    http: { method: 'GET', path: '/model-catalog' },
  },

  // -- deployments & previews (#2170) -----------------------------------------
  // The verticals this team pushed (`{slug}` is the full registry id, `acme-co/helpdesk`, sent
  // percent-encoded). Reads are open to every role (a viewer sees what they may not touch); the
  // writes ask the dashboard scope's `dashboard:provision-app` first (#1595), exactly as the
  // cookie routes they replace did. Every route below resolves the slug against the TEAM'S OWN
  // verticals, so a slug another team pushed answers as an unknown one.
  'dashboard/list-deployments': {
    summary: 'Newest and channel versions per app, newest first. Pass versions=all for history or a count for recent versions.',
    input: z.object({
      versions: z.string().regex(/^(all|[1-9][0-9]*)$/).optional(),
    }),
    output: z.array(deploymentRow),
    http: { method: 'GET', path: '/deployments' },
  },
  'dashboard/promote-deployment': {
    summary: 'Promote a version to prod (self-serve while the vertical is private; the registry gates migration and permission changes on a bound acknowledgement)',
    input: z.object({
      slug: z.string().min(1),
      channel: channelName,
      versionId: z.string().min(1),
      // #2333: `review` binds the acknowledgements to the review they answer.
      acknowledge: promotionAcknowledgement.optional(),
    }),
    // A declared route owes an output; the cookie route's empty 204 becomes this 200. K-79: the
    // installs it took no safety copy of, each with why; the migration runs on them without one.
    // `heldInstalls`: the suspended and archived ones it did not copy, in counts.
    output: z.object({
      promoted: z.literal(true),
      safetyCopiesSkipped: z.array(z.object({ scopeId: z.string(), reason: z.string() })).optional(),
      installsNotMoved: z.array(z.object({ scopeId: z.string(), reason: z.string(), overtaken: z.boolean().optional(), intact: z.boolean().optional() })).optional(),
      heldInstalls: z.object({ suspended: z.number().int(), archived: z.number().int(), otherTeams: z.number().int() }).optional(),
      warnings: z.array(z.string()).optional(),
    }),
    http: { method: 'POST', path: '/deployments/{slug}/promote' },
  },
  'dashboard/get-promotion-review': {
    summary: 'What promoting a version to prod would change in the permission surface and the SQL, read before the acknowledgement is given',
    input: z.object({ slug: z.string().min(1), versionId: z.string().min(1) }),
    output: promotionReviewRow,
    http: { method: 'GET', path: '/deployments/{slug}/promote-review' },
  },
  'dashboard/list-channel-history': {
    summary: "One channel's promotion timeline, newest first: the rollback picker",
    input: z.object({ slug: z.string().min(1), channel: channelName }),
    output: z.array(channelHistoryRow),
    http: { method: 'GET', path: '/deployments/{slug}/channels/{channel}/history' },
  },
  'dashboard/list-deployment-failures': {
    summary: "A vertical's recorded deploy, preview and provision failures, newest first (one page of 50)",
    input: z.object({ slug: z.string().min(1) }),
    output: z.array(deployFailureRow),
    http: { method: 'GET', path: '/deployments/{slug}/failures' },
  },
  'dashboard/get-deployment-releases': {
    summary: "A vertical's release ledger: each version against its go-live, adoption and health",
    input: z.object({ slug: z.string().min(1) }),
    output: releasesView,
    http: { method: 'GET', path: '/deployments/{slug}/releases' },
  },
  'dashboard/get-deployment-traffic': {
    summary: "A vertical's traffic over the last `hours` (1–72, default 24) with every push and go-live marked",
    input: z.object({ slug: z.string().min(1), hours: z.number().int().min(1).max(72).optional() }),
    output: trafficSeries,
    http: { method: 'GET', path: '/deployments/{slug}/traffic' },
  },
  'dashboard/list-deployment-issues': {
    summary: "A vertical's failures grouped by shape, over the evidence window",
    input: z.object({ slug: z.string().min(1) }),
    output: z.array(failureGroupRow),
    http: { method: 'GET', path: '/deployments/{slug}/issues' },
  },
  'dashboard/delete-deployment': {
    summary: 'Remove a vertical from the registry (refused for a published vertical, and while any scope still runs it)',
    input: z.object({ slug: z.string().min(1) }),
    // A declared route owes an output; the cookie route's empty 204 becomes this 200.
    output: z.object({ removed: z.literal(true) }),
    http: { method: 'DELETE', path: '/deployments/{slug}' },
  },
  'dashboard/list-bound-scopes': {
    summary: 'The installs a vertical still backs: the list a refused delete is counting',
    input: z.object({ slug: z.string().min(1) }),
    output: z.object({ live: z.number().int(), archived: z.number().int(), scopes: z.array(boundScopeRow) }),
    http: { method: 'GET', path: '/deployments/{slug}/scopes' },
  },
  'dashboard/review-scope-move': {
    summary: "What moving the chosen installs onto another of this team's verticals would apply, and the binding to acknowledge it with",
    input: z.object({ slug: z.string().min(1), scopeIds: z.array(z.string().min(1)).min(1).max(100), target: z.string().min(1) }),
    output: z.object({ scopes: z.array(moveReviewRow) }),
    http: { method: 'POST', path: '/deployments/{slug}/scopes/move-review' },
  },
  'dashboard/move-scopes': {
    summary: "Rebind the chosen installs onto another of this team's verticals, stopping at the first refusal",
    input: z.object({
      slug: z.string().min(1),
      scopeIds: z.array(z.string().min(1)).min(1).max(100),
      target: z.string().min(1),
      ackMigrations: z.boolean().optional(),
      // #2347: per scope, the rebind review its acknowledgement answers.
      reviews: z.record(z.string(), reviewBinding).optional(),
    }),
    output: z.object({
      moved: z.array(z.string()),
      /** `reason` (#2347): the review the acknowledgement answered moved, or none was sent. */
      refusal: z
        .object({ scopeId: z.string(), message: z.string(), reason: z.enum([REBIND_REVIEW_REASONS.stale, REBIND_REVIEW_REASONS.unbound]).optional() })
        .nullable(),
    }),
    http: { method: 'POST', path: '/deployments/{slug}/scopes/move' },
  },
  'dashboard/retire-scopes': {
    summary: 'Retire the chosen installs: release their names, archive and reap them. Wipes storage; `confirm` must be the count typed',
    input: z.object({
      slug: z.string().min(1),
      scopeIds: z.array(z.string().min(1)).min(1).max(100),
      // What the caller TYPED, verbatim — checked server-side against how many scopes are retired.
      confirm: z.string(),
      // D-84: a plugin among them is wiped with its data, so its retire carries the confirmation that the
      // export was offered, as a single delete does. Without it nothing is retired and `needsExport` says why.
      exportOffered: z.boolean().optional(),
      // #5537: delete one selected snapshot fork without a copy, after `failure.copyRefused` named it.
      // `acknowledge` is what the person TYPED; `reason` goes into the platform's audit entry.
      withoutCopy: z.object({ scopeId: z.string().min(1), acknowledge: z.string(), reason: z.string().trim().min(1).max(500) }).optional(),
    }),
    output: z.object({
      retired: z.array(z.string()),
      failure: z.object({ scopeId: z.string(), message: z.string(), copyRefused: z.literal(true).optional(), unanswered: z.literal(true).optional() }).nullable(),
      // The retired installs some of whose stored data could not be deleted (recorded by the plane).
      dataLeft: z.array(z.string()).optional(),
      // #5796: the team's kept addresses these archives released to stay within its limit.
      releasedAddresses: z.array(z.string()).optional(),
      // Set when nothing was retired because a plugin is among the chosen and `exportOffered` was not sent.
      needsExport: z.array(z.object({ scopeId: z.string(), name: z.string(), canExport: z.boolean().optional() })).optional(),
    }),
    http: { method: 'POST', path: '/deployments/{slug}/scopes/retire' },
  },
  'dashboard/list-previews': {
    summary: "A vertical's live previews: each a scope with data bound to a version, at its own `--<tag>` URL",
    input: z.object({ slug: z.string().min(1) }),
    output: z.array(previewRow),
    http: { method: 'GET', path: '/deployments/{slug}/previews' },
  },
  'dashboard/create-preview': {
    summary: 'Create a preview of an admitted version, or re-use the one with this tag (`reused`); `ttlHours: null` pins it',
    input: z.object({
      slug: z.string().min(1),
      tag: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/, 'tag must be a short DNS-safe label, e.g. pr-123'),
      versionId: z.string().min(1),
      // `null` PINS the preview (a long-lived test env); absent = the plane's 72h default.
      ttlHours: z.number().int().positive().max(720).nullable().optional(),
      empty: z.boolean().optional(),
      sourceScopeId: z.string().optional(),
      surface: z.string().optional(),
      refresh: z.boolean().optional(),
    }),
    output: previewCreated,
    http: { method: 'POST', path: '/deployments/{slug}/previews' },
    status: 201,
  },
  'dashboard/delete-preview': {
    summary: 'Reap one preview by tag; idempotent (`deleted: null` when it was already gone)',
    input: z.object({ slug: z.string().min(1), tag: z.string().min(1) }),
    output: z.object({ deleted: z.string().nullable() }),
    http: { method: 'DELETE', path: '/deployments/{slug}/previews/{tag}' },
  },
  'dashboard/bind-preview-domain': {
    summary: "Attach a custom domain to a preview's scope: what makes a pinned preview a long-lived test environment",
    input: z.object({
      slug: z.string().min(1),
      tag: z.string().min(1),
      domain: z.string().min(1).max(253),
      surface: z.string().min(1).max(32).optional(),
      // An additive alias next to the `--<tag>` URL; never silently demotes it.
      canonical: z.boolean().optional(),
    }),
    output: previewDomainRow,
    http: { method: 'POST', path: '/deployments/{slug}/previews/{tag}/domain' },
    status: 201,
  },

  // -- git import (#2170) -----------------------------------------------------
  // The team's GitHub connections (one per account) and the one-click CI that wires a repo to
  // push into THIS team. Connecting and setting up CI ask `dashboard:manage-integrations` in the
  // dashboard scope first (`dashboard/begin-connection`), as the cookie routes they replace did.
  'dashboard/connect-github': {
    summary: "Begin connecting a GitHub account to this team: the App's install URL, carrying a state signed for this team and caller",
    output: z.object({ url: z.string() }),
    http: { method: 'POST', path: '/github/connect' },
  },
  'dashboard/list-github-repos': {
    summary: "The repos one of this team's GitHub accounts granted (`account` omitted: the oldest), and every connected account",
    input: z.object({ account: z.string().min(1).optional() }),
    output: z.object({
      configured: z.boolean(),
      connected: z.boolean(),
      account: z.string().nullable().optional(),
      accounts: z.array(z.string()),
      repos: z.array(z.object({ fullName: z.string(), defaultBranch: z.string(), private: z.boolean(), updatedAt: z.string() })),
    }),
    http: { method: 'GET', path: '/github/repos' },
  },
  'dashboard/list-github-branches': {
    summary: "A repo's branches, read through one of this team's GitHub accounts",
    input: z.object({ repo: githubRepo, account: z.string().min(1).optional() }),
    output: z.object({ branches: z.array(z.object({ name: z.string() })) }),
    http: { method: 'GET', path: '/github/branches' },
  },
  'dashboard/setup-github-ci': {
    summary: "One-click deploy: commit the workflow to a repo and store a push credential for this team as its secret",
    // A conflicting repo link or occupied workflow path returns 409 before GitHub writes.
    input: z.object({
      repo: githubRepo,
      branch: z.string().min(1).max(200),
      /** Which connected account holds the repo; omitted, the oldest. */
      account: z.string().min(1).optional(),
      /** The vertical's directory inside the repo (monorepo); omitted, the repo root. */
      path: z.string().min(1).max(300).optional(),
      /**
       * Which PRs preview. Omitted: the mode the repo's link stores explicitly, else
       * `on-request` — also for a repo whose older workflow previews every PR.
       */
      previews: previewMode.optional(),
    }),
    // `ok: false` is an installation approved before the App's write permissions: re-approve, or set it up by hand.
    output: z.union([
      z.object({
        ok: z.literal(true), workflowPath: z.string(), workflowUpdated: z.boolean(), branch: z.string(), vertical: z.string(), previews: previewMode,
        /**
         * #2953: what became of the vertical's project repository. `created`: the vertical had no
         * project and now builds from this repository; `unchanged`: it already did; `refused`: it
         * builds from another one, kept as it is; `unavailable`: it could not be asked, and a re-run
         * asks again. Never a reason to fail the setup: the workflow and its credential are written.
         * A `string`, not an enum (#2401): all but `unavailable` are the plane's, which ships separately.
         */
        project: z.object({ outcome: z.string(), reason: z.string().optional() }),
      }),
      z.object({ ok: z.literal(false), needsPermissions: z.literal(true) }),
    ]),
    http: { method: 'POST', path: '/github/setup-ci' },
  },
  'dashboard/github-workflow-preview': {
    summary: "The deploy workflow to commit by hand, from the same generator one-click setup uses",
    // Omitted, `repo` reads `owner/app` and `branch` `main`; `path` is checked as setup-ci checks it.
    // `previews` omitted reads `on-request`, the generator's default.
    input: z.object({ repo: z.string().optional(), branch: z.string().optional(), path: z.string().optional(), previews: previewMode.optional() }),
    output: z.object({ workflowPath: z.string(), workflow: z.string() }),
    http: { method: 'GET', path: '/github/workflow-preview' },
  },
  // `slug` on this and the routes below (#2949): which of the repository's apps, when this team deploys
  // more than one from it. Omitted, the team's only link is meant; with several, a 409 lists them.
  'dashboard/github-repo-link': {
    summary: "Whether one-click setup linked a repo to this team, and the preview mode setup would commit",
    // A repo linked to another team reads as not linked: this answer names no other team.
    // `previews` is what setup would commit unless told otherwise: the link's explicit choice,
    // else `on-request`.
    input: z.object({ repo: githubRepo, slug: z.string().min(1).max(100).optional() }),
    // `pushBuilds` (D-66): the team owner's consent to have pushes to `branch` build the app, null
    // when none was given; a repo not linked to this team reads as none. `pushBuildsOn`: whether
    // this environment starts builds from pushes at all, so the card can say when it does not.
    // `canSetPushBuilds`: whether the caller is the team owner, who alone changes the consent.
    // `pushBuildsFrom`: the branch whose pushes can build, which is the app's project's and not
    // the one setup or the card names; with no such branch, why.
    output: z.object({
      linked: z.boolean(),
      slug: z.string().nullable(),
      // This team's apps on the repository, by slug, for the card's picker (#2949). With several and none
      // named, `linked` is false and `slug` null: the answer is about no one app until one is picked.
      apps: z.array(z.object({ slug: z.string(), path: z.string().nullable() })),
      previews: previewMode,
      pushBuilds: pushBuildConsent.nullable(),
      pushBuildsOn: z.boolean(),
      canSetPushBuilds: z.boolean(),
      pushBuildsFrom: z.object({
        branch: z.string().nullable(),
        /** `no-project`, `elsewhere` (a hosted or another repository) or `unread` (it could not be asked); null with a branch. */
        reason: z.enum(['no-project', 'elsewhere', 'unread']).nullable(),
      }),
    }),
    http: { method: 'GET', path: '/github/repo-link' },
  },
  'dashboard/set-github-push-builds': {
    summary: "Turn building on push on or off for a repo this team linked: the team owner's consent, stored with the link",
    // D-66: only the team owner (403 otherwise), only on a repo this team linked (404 otherwise).
    // `on` names the branch whose pushes build; turning it on again for that branch keeps the
    // consent as first given. Stored only: nothing starts a build from a push yet (#2955).
    // A flat object rather than a union on `on`, so the generated client can type it; turning
    // it on without a branch is refused with a 400 by the handler, and for a branch the app's
    // project does not build from with a 409, since no push to it would ever build.
    input: z.object({ repo: githubRepo, slug: z.string().min(1).max(100).optional(), on: z.boolean(), branch: z.string().min(1).max(200).optional() }),
    output: z.object({ pushBuilds: pushBuildConsent.nullable() }),
    http: { method: 'POST', path: '/github/push-builds' },
  },
  'dashboard/github-project': {
    summary: "Which repository a linked repo's app builds from, and whether the caller may move a hosted one to that repo",
    // #2953: only for a repo this team linked (404 otherwise).
    input: z.object({ repo: githubRepo, slug: z.string().min(1).max(100).optional() }),
    output: z.object({
      /** The app, as its versions are registered. */
      vertical: z.string(),
      /** `none`, `github` or `artifacts` (a repository Substrat hosts). A `string`, not an enum (#2401): the plane's word. */
      state: z.string(),
      /** The project a re-point names; null when there is none. */
      projectId: z.string().nullable(),
      /** The directory setup linked, `.` for the repo root; null on a link from before it was kept. */
      directory: z.string().nullable(),
      /** Whether the caller is the team owner, who alone moves the project. */
      canRepoint: z.boolean(),
    }),
    http: { method: 'GET', path: '/github/project' },
  },
  'dashboard/repoint-github-project': {
    summary: "Build a linked app from its GitHub repository instead of the repository Substrat hosts for it: the team owner's explicit choice",
    // D-66, #2953: only the team owner (403), only a repo this team linked (404), and only the
    // hosted project the caller was shown, by its id. `refused` says why nothing changed.
    input: z.object({ repo: githubRepo, slug: z.string().min(1).max(100).optional(), branch: z.string().min(1).max(200), projectId: z.string().min(1).max(100) }),
    output: z.object({ outcome: z.string(), reason: z.string().optional() }),
    http: { method: 'POST', path: '/github/project' },
  },
  'dashboard/github-preview-request': {
    summary: "One PR of a linked repo and its preview: what the Build preview page shows",
    input: z.object({ repo: githubRepo, slug: z.string().min(1).max(100).optional(), pr: z.coerce.number().int().positive() }),
    output: z.object({
      repo: z.string(),
      pr: z.number().int(),
      slug: z.string(),
      title: z.string(),
      htmlUrl: z.string(),
      state: z.enum(['open', 'closed']),
      /** The PR carries the `preview` label, so the repo's CI is (or was) building its preview. */
      requested: z.boolean(),
      /** The preview's URL once one exists. */
      previewUrl: z.string().nullable(),
      /** Whether the caller may press Build preview (`dashboard:provision-app`). */
      canRequest: z.boolean(),
    }),
    http: { method: 'GET', path: '/github/preview-request' },
  },
  'dashboard/team-build': {
    summary: 'One platform build of this team: what its check runs on GitHub link to',
    input: z.object({ buildId: z.string().min(1).max(100) }),
    output: teamBuild.extend({
      /** `building`, `built`, `failed` or `interrupted` (`teamBuild`); the plane may come to answer one more. */
      outcome: z.string(),
      /** Whether what the build printed was left out: only someone who may manage the team's apps reads it. */
      outputHidden: z.boolean(),
    }),
    http: { method: 'GET', path: '/builds/{buildId}' },
  },
  'dashboard/request-github-preview': {
    summary: "Build a PR's preview: label it `preview` through the GitHub App, which starts the repo's preview job",
    input: z.object({ repo: githubRepo, slug: z.string().min(1).max(100).optional(), pr: z.number().int().positive() }),
    // `ok: false` is an installation that may not write labels: re-approve the App, or add the label by hand.
    output: z.union([z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), needsPermissions: z.literal(true) })]),
    http: { method: 'POST', path: '/github/preview-request' },
  },

  // -- findings (#1748) ------------------------------------------------------
  'dashboard/list-findings': {
    summary: "One page of this team's findings, most recently seen first",
    // `limit` defaults to 100 and tops out at 500; `cursor` is the previous page's `nextCursor`, opaque.
    input: z.object({
      status: findingStatus.optional(),
      kind: findingKind.optional(),
      limit: z.number().int().min(1).max(FINDINGS_LIMIT_MAX).optional(),
      cursor: z.string().min(1).optional(),
    }),
    // `available: false` is a plane that predates findings — said as such, never as an empty inbox.
    // `nextCursor` is null when the walk is over. `cut` is true only when a control plane that
    // predates paging returned a full page it cannot continue: the list may be longer than shown.
    output: z.object({ available: z.boolean(), entries: z.array(findingRow), nextCursor: z.string().nullable(), cut: z.boolean() }),
    http: { method: 'GET', path: '/findings' },
  },
  'dashboard/set-finding-status': {
    summary: "Acknowledge, resolve or reopen one of this team's findings",
    input: z.object({ id: z.string().min(1), status: findingStatusInput }),
    output: findingRow,
    http: { method: 'PUT', path: '/findings/{id}/status' },
  },
  'dashboard/list-finding-rules': {
    summary: "This team's suppress rules; `active` keeps the unexpired ones",
    input: z.object({ active: z.boolean().optional() }),
    output: z.object({ entries: z.array(findingRuleRow) }),
    http: { method: 'GET', path: '/findings/rules' },
  },
  'dashboard/create-finding-rule': {
    summary: 'Suppress with a rule: a scope plus an expiry, audited by the plane',
    input: findingRuleIn,
    output: z.object({ rule: findingRuleRow, suppressed: z.number().int().nonnegative() }),
    http: { method: 'POST', path: '/findings/rules' },
    status: 201,
  },
  'dashboard/revoke-finding-rule': {
    summary: 'End a suppress rule now',
    input: z.object({ ruleId: z.string().min(1) }),
    output: findingRuleRow,
    http: { method: 'DELETE', path: '/findings/rules/{ruleId}' },
  },

  // -- AI-written text (#1749) ------------------------------------------------
  'dashboard/ask': {
    summary: 'Ask the dashboard assistant a question about this team, read-only, as the assistant stream protocol',
    input: askInput,
    // Events of the assistant's stream protocol (`@substrat-run/contracts/assistant-stream`). Each is
    // parsed with the protocol's strict schema before it is sent; a client reads them with
    // `readAssistantStreamEvent`, which is forward-compatible where this declaration cannot be.
    output: z.object({ events: z.array(z.record(z.string(), z.unknown())) }),
    http: { method: 'POST', path: '/assistant/ask' },
  },
  'dashboard/explanations-status': {
    summary: 'Whether this deployment writes AI text, and the caller’s budget for today',
    input: z.object({}),
    output: explanationView,
    http: { method: 'GET', path: '/explanations' },
  },
  'dashboard/get-finding-explanation': {
    summary: "The newest AI explanation of one of this team's findings, and today's budget",
    input: findingExplanationInput,
    output: explanationView,
    http: { method: 'GET', path: '/findings/{id}/explanation' },
  },
  'dashboard/write-finding-explanation': {
    summary: "Write an AI explanation of one of this team's findings from its evidence",
    input: findingExplanationInput,
    output: explanationView,
    http: { method: 'POST', path: '/findings/{id}/explanation' },
  },
  'dashboard/get-process-note': {
    summary: "The newest AI note under one app's process map, and today's budget",
    input: processNoteInput,
    output: explanationView,
    http: { method: 'GET', path: '/apps/{scopeId}/processes/note' },
  },
  'dashboard/write-process-note': {
    summary: "Write an AI note under one app's process map from its replayed counts",
    input: processNoteInput,
    output: explanationView,
    http: { method: 'POST', path: '/apps/{scopeId}/processes/note' },
  },
});

/** One team the signed-in login belongs to — a row of the team switcher. */
export const teamSummary = z.object({ id: z.string(), name: z.string(), slug: z.string() });

/** Signed in, and in no team yet: the app shows "name your first team". */
export const onboardingView = z.object({
  needsOnboarding: z.literal(true),
  email: z.string().nullable(),
  name: z.string().nullable(),
});

/** Signed in, in at least one team: the team the cookie picks, every team, and the caller's role on it. */
export const accountView = z.object({
  principal: z.string(),
  tenant: z.string(),
  dashboardScope: z.string(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  teams: z.array(teamSummary),
  currentTeamId: z.string(),
  roleKey: z.string().nullable(),
});

export const workspaceDeployments = teamSummary.extend({
  deployments: z.array(deploymentRow),
  error: z.string().optional(),
});

/**
 * The team-less routes (#2170): the ones that are about the signed-in LOGIN rather than one
 * team, so no path can name a team for them — who am I, make a team, pick the team `/` opens
 * on, join one by invite.
 *
 * `worker.ts` mounts these under `/api` with a context that verifies the session and nothing
 * more: `dashboardRoutes`' membership check would refuse exactly the callers these exist for
 * (a login with no team yet, an invitee not in the team they are joining). A separate table
 * rather than entries in `dashboardRoutes` because that table's base path IS the team, and
 * the browser client is generated per table for the same reason
 * (`web/src/lib/account-api.generated.ts`, beside the team client).
 *
 * Writes of the `sb_team` cookie stay in the handlers: it is "the team `/` lands on", which
 * create, switch and accept each move. The routes that run before sign-in are `publicRoutes`,
 * below. Undeclared on purpose: webhooks, OAuth callbacks and the connector consent start
 * (their callers are providers or a top-level navigation, not this app's client).
 */
export const accountRoutes = defineRoutes({
  'dashboard/workspace-deployments': {
    summary: 'Latest and served deployments grouped by workspace the signed-in person can read',
    output: z.array(workspaceDeployments),
    http: { method: 'GET', path: '/workspaces/deployments' },
  },
  'dashboard/me': {
    summary: 'Who is signed in: their teams and the current one, or that they have none yet',
    output: z.union([onboardingView, accountView]),
    http: { method: 'GET', path: '/me' },
  },
  'dashboard/create-team': {
    summary: 'Create a team with the caller as owner, and make it the one `/` opens on',
    input: z.object({ name: z.string().trim().min(1).max(100) }),
    output: z.object({ teamId: z.string() }),
    http: { method: 'POST', path: '/teams' },
    status: 201,
  },
  'dashboard/switch-team': {
    summary: 'Make one of the caller’s teams the one `/` opens on',
    input: z.object({ teamId: z.string().min(1) }),
    output: z.object({ teamId: z.string() }),
    http: { method: 'POST', path: '/teams/switch' },
  },
  // Not `dashboard/accept-invite`: that is the module operation this route's handler invokes.
  'dashboard/accept-team-invite': {
    summary: 'Join a team by an invite link: 200 joined, 202 accepted with access still landing',
    input: z.object({ token: z.string().min(1) }),
    output: z.object({ teamId: z.string(), already: z.boolean().optional(), pending: z.boolean().optional() }),
    http: { method: 'POST', path: '/invites/accept' },
    statuses: [200, 202],
  },
  // A session and nothing more: someone with no team yet is the likeliest to have a question.
  'dashboard/support-identity': {
    summary: 'The support desk to embed and a signed claim of who is asking, or `desk: null` when there is none',
    output: z.union([
      z.object({ desk: z.null() }),
      z.object({ desk: z.string(), user: z.string(), signature: z.string() }),
    ]),
    http: { method: 'GET', path: '/support/identity' },
  },
});

/**
 * The routes that run before sign-in (#2170), mounted under `/api` with no session check: each
 * carries its own authority or needs none. The invite preview's signed token is the authority
 * (the link was mailed to the invitee, and joining still takes the invited, verified email);
 * the catalog is this deployment's published verticals, the same for every caller. Generated
 * into the same browser client as `accountRoutes`, whose base path they share.
 */
export const publicRoutes = defineRoutes({
  'dashboard/preview-team-invite': {
    summary: 'The team and invited address behind an invite link, for the accept screen and the login prefill',
    input: z.object({ token: z.string().min(1) }),
    output: z.object({ teamName: z.string(), email: z.string(), roleKey: inviteRole }),
    http: { method: 'GET', path: '/invites/preview' },
  },
  'dashboard/public-catalog': {
    summary: 'This deployment’s published verticals, the same for every caller',
    output: z.array(catalogRow),
    http: { method: 'GET', path: '/catalog' },
  },
});
