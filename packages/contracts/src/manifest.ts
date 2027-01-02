import { z } from 'zod';
import { moduleId, permissionKey, verticalSlug } from './ids.js';
import { eventType } from './events.js';
import { uploadLinkPolicy } from './attachments.js';
import { sourceReadDeclaration } from './source-item.js';
import { sourceWriteDeclaration } from './source-upload.js';
import { offerSpec, peerSpec, useSpec } from './peer.js';
import { contractMemberName, parseContractName } from './app-contracts.js';
import { MAX_DELEGATED_PERMISSIONS, OWN_KEYS, delegationChannels } from './delegations.js';
import { connectionLandingSpec } from './connection-landing.js';
import { isKernelNamespace } from './object-ref.js';
import { entityStateDeclaration } from './entity-state.js';
import { subjectErasureDeclaration } from './subject-erasure.js';
import { updatedStampDeclaration } from './entity-stamps.js';

// The manifest is what makes a module self-describing — to agents now, to
// strangers buying it later (§5.6 of the plan, §7.1 of the design doc).

export const semverVersion = z
  .string()
  .regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z-.]+)?(\+[0-9A-Za-z-.]+)?$/);

/**
 * One app of the tenant that may act for a person HERE (#3161), as a module manifest's
 * `delegations` entry: the actor's registry slug, the keys of this vertical it may act with, and
 * the token-exchange channels it may use (`delegations.ts`; absent is `mcp` alone, as for a
 * delivered grant). The dashboard turns it into the delegation grant it delivers to the team's
 * auth-server.
 *
 * The keys are a CEILING over what the person already holds here, never a grant: a delegated
 * call runs as the person, so a key they lack stays refused whatever this lists, and one they
 * hold but this omits is refused to the actor.
 *
 * `permissions: 'own'` ({@link OWN_KEYS}, #3360) lists no keys: the actor may act with whatever
 * the person holds here, as the person would. It reaches the `mcp` channel only (the issuer
 * refuses a `peer` exchange for it), and a person's call through the master's MCP endpoint needs
 * the grant to name both `mcp` and `peer`. Every module naming one actor declares the same form:
 * `own` beside a key list is refused when the registry is built (`delegationRowsOf`).
 */
export const manifestDelegation = z
  .object({
    /** The other app of the tenant that may act here, by registry slug. Or name `contract` instead. */
    actor: verticalSlug.optional(),
    /**
     * D-89 (row 14): instead of an app, a contract this vertical offers, in its canonical
     * `@<owner>/<name>@<major>` spelling. Whichever install a tenant binds here for that contract may
     * act for a person here, on the `peer` channel alone, and no other install: the host names no app.
     */
    contract: z.string().min(1).optional(),
    permissions: z.union([
      z
        .array(permissionKey)
        .min(1)
        .max(MAX_DELEGATED_PERMISSIONS)
        .refine((ks) => new Set(ks).size === ks.length, { message: 'a delegation lists each permission at most once' }),
      z.literal(OWN_KEYS),
    ]),
    channels: delegationChannels.optional(),
  })
  .strict()
  .refine((d) => (d.actor === undefined) !== (d.contract === undefined), {
    message: 'a delegation names one app (`actor`) or one contract (`contract`)',
    path: ['actor'],
  })
  .refine((d) => d.contract === undefined || parseContractName(d.contract)?.canonical === d.contract, {
    message: 'a delegation names a contract in its canonical @<owner>/<name>@<major> spelling',
    path: ['contract'],
  })
  // A contract names no app, so only a bound install's call reaches it: the `peer` channel, with a key
  // list. The `mcp` channel's grant is addressed to one app, which a contract does not name.
  .refine((d) => d.contract === undefined || (d.permissions !== OWN_KEYS && d.channels !== undefined && d.channels.length === 1 && d.channels[0] === 'peer'), {
    message: 'a delegation to a contract lists its keys and names the peer channel alone',
    path: ['channels'],
  })
  // The issuer refuses a `peer` exchange for the person's own keys, so on `peer` alone they would
  // read as a delegation that works and admit nothing. Absent channels are `mcp`.
  .refine((d) => d.permissions !== OWN_KEYS || d.channels === undefined || d.channels.includes('mcp'), {
    message: "the person's own keys reach the mcp channel only, so a delegation of them names mcp",
    path: ['channels'],
  });
export type ManifestDelegation = z.infer<typeof manifestDelegation>;

/**
 * D-89 (row 14 step 3-2, owner decision 2026-12-17): the delegations an app's offers imply. An install
 * a tenant bound here for a contract, whose own use of it says it calls as the person (`as: 'person'`),
 * may act for the person signed in to it with the keys the offer opens, on the `peer` channel: the offer
 * is the host's consent, its keys the ceiling, as a `delegations` entry naming the contract would be.
 * One entry per contract, its keys merged across the offers naming it. None for a contract a declared
 * delegation already names, whose keys stand instead, nor for an offer that opens no key.
 *
 * Who may act under one is not decided here. The scope host counts its keys only for a calling install
 * it finds bound for the contract (`delegationThroughBindings`), and the team's auth-server exchanges a
 * person's token only for a bound install whose running version uses the contract as the person (the
 * dashboard's delegation pass), so an install that uses the contract as the app gets none.
 */
export function offerDelegations(
  declared: readonly Pick<ManifestDelegation, 'contract'>[],
  offers: readonly { readonly contract: string; readonly permissions: readonly string[] }[],
): ManifestDelegation[] {
  const named = new Set(declared.flatMap((d) => (d.contract !== undefined ? [d.contract] : [])));
  const keys = new Map<string, Set<string>>();
  for (const o of offers) {
    if (named.has(o.contract) || o.permissions.length === 0) continue;
    const held = keys.get(o.contract) ?? new Set<string>();
    for (const k of o.permissions) held.add(k);
    keys.set(o.contract, held);
  }
  // A stored row a delegation cannot carry (a name or key that does not parse, more keys than one
  // carries) implies none: its contract's offer is withheld, and every other entry still stands.
  return [...keys.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([contract, held]) => {
      const entry = manifestDelegation.safeParse({ contract, permissions: [...held].sort(), channels: ['peer'] });
      return entry.success ? [entry.data] : [];
    });
}

export const permissionDeclaration = z.object({
  key: permissionKey,
  description: z.string().min(1), // fuel for the human-readable permission diff (§4.3)
  // Who may hold this key. Absent means anyone, as every key before this field. `system` reserves
  // it to a system principal: `lint:permissions` and `substrat push` refuse it in any role a person
  // can hold and in any entity grant shape, and a host's role doors refuse to confer it on a person
  // (`reserved-keys.ts`, #2430). The module that owns the key says so where it declares it. There
  // is no `person`: nothing would enforce "never a system principal's".
  holder: z.literal('system').optional(),
});
export type PermissionDeclaration = z.infer<typeof permissionDeclaration>;

export const eventTypeRef = z.object({
  type: eventType,
  schemaVersion: z.number().int().positive(),
});
export type EventTypeRef = z.infer<typeof eventTypeRef>;

/**
 * The sender's half of delivery policy for one emitted type (K-74, rfc/broker-and-tenant-isolation.md
 * §4.5–§4.6, #3488). Every field optional, and the whole declaration too: an undeclared type is
 * unordered, lives until the broker's own bounds, and may be repeated, which is what every message
 * was before the declaration existed.
 *
 * - `key` names the ordering lane. `'entity'` is the event's own entity, as `<type>:<id>`; `{ field }`
 *   is a top-level field of the payload, read as text. A receiver whose subscription asks for order
 *   gets the messages of one key one at a time, in commit order; every other receiver ignores it. A
 *   key is an id, never a person's data: it is kept beside the message and no erasure rewrites it,
 *   so `manifestOperations` refuses a field that is the event's subject.
 * - `ttl` is how long a message is worth delivering, from its commit. One a receiver has not taken
 *   by then goes to that receiver's dead letter, and is not resent from there.
 * - `repeatSafe: false` says a second delivery of one message is not harmless outside the platform.
 *   It travels with the message, so a receiver reaching the internet and the dead-letter view can
 *   read it. Inside the platform a repeat is dropped by message id either way.
 */
export const senderDelivery = z
  .object({
    key: z.union([z.literal('entity'), z.object({ field: z.string().min(1) }).strict()]).optional(),
    ttl: z.object({ minutes: z.number().int().positive() }).strict().optional(),
    repeatSafe: z.boolean().optional(),
  })
  .strict();
export type SenderDelivery = z.infer<typeof senderDelivery>;

/** An event type this module emits, and the sender's delivery declaration for it (#3488). */
export const emittedEventRef = eventTypeRef.extend({
  delivery: senderDelivery.optional(),
});
export type EmittedEventRef = z.infer<typeof emittedEventRef>;

/** The most attempts a subscription may ask for, and the longest single wait between two (K-74). */
export const MAX_RECEIVER_ATTEMPTS = 50;
export const MAX_RECEIVER_BACKOFF_MS = 24 * 60 * 60_000;
/** The shortest first wait a subscription may ask for: the platform's own default (`DEFAULT_DELIVERY_POLICY`). */
export const MIN_RECEIVER_BACKOFF_MS = 1_000;
/**
 * The longest wait the platform's policy allows (`DEFAULT_DELIVERY_POLICY.backoff.maxMs` in the kernel,
 * held equal to this by its tests). A declaration that leaves `maxMs` out is resolved over it, so a
 * declared `initialMs` is judged against it.
 */
export const DEFAULT_RECEIVER_MAX_BACKOFF_MS = 10 * 60_000;

/**
 * The receiver's half of delivery policy for one subscription to another vertical's events (K-74,
 * rfc/broker-and-tenant-isolation.md §4.5–§4.6). Every field optional, and the whole declaration
 * too: what is left out is the platform's (`DEFAULT_DELIVERY_POLICY` in the kernel), which is what
 * every subscription had before the declaration existed.
 *
 * - `attempts`: how many deliveries before the message goes to the receiver's dead letter.
 * - `backoff`: the wait after the n-th failure is `initialMs * multiplier^(n-1)`, at most `maxMs`.
 * - `jitter`: the part of each wait drawn at random, 0 to 1.
 * - `ordered`: deliver one sender key at a time, in commit order. It orders only what the sender
 *   keys (`events.emits[].delivery.key`); an unkeyed message stays unordered.
 *
 * Only a subscription with `from` may declare one: an in-scope consume runs in its commit's own
 * tail and no broker delivers it, so a policy there would govern nothing. Bounded so a declaration
 * cannot make a broker hammer a receiver or hold a message for longer than its dead letter is kept.
 */
export const receiverDelivery = z
  .object({
    attempts: z.number().int().min(1).max(MAX_RECEIVER_ATTEMPTS).optional(),
    backoff: z
      .object({
        initialMs: z.number().int().min(MIN_RECEIVER_BACKOFF_MS).max(MAX_RECEIVER_BACKOFF_MS).optional(),
        multiplier: z.number().min(1).max(10).optional(),
        maxMs: z.number().int().min(MIN_RECEIVER_BACKOFF_MS).max(MAX_RECEIVER_BACKOFF_MS).optional(),
      })
      .strict()
      // Judged as resolved: an undeclared `maxMs` is the platform's, which would otherwise clamp a
      // longer declared first wait without saying so.
      .refine((b) => (b.initialMs ?? MIN_RECEIVER_BACKOFF_MS) <= (b.maxMs ?? DEFAULT_RECEIVER_MAX_BACKOFF_MS), {
        message: `a backoff’s initialMs is at most its maxMs (${DEFAULT_RECEIVER_MAX_BACKOFF_MS} ms when maxMs is left out)`,
      })
      .optional(),
    jitter: z.number().min(0).max(1).optional(),
    ordered: z.boolean().optional(),
  })
  .strict();
export type ReceiverDelivery = z.infer<typeof receiverDelivery>;

/**
 * An event type this module consumes (#1705). Without `from` it means what `consumes` always
 * meant: an event emitted IN THIS SCOPE, delivered by the in-scope dispatch.
 *
 * With `from` it names ANOTHER VERTICAL — its owner-prefixed registry slug — whose
 * instance in the same tenant exports the type. Such an entry is never wired into the
 * in-scope dispatch. Its handler goes in `ModuleRegistration.imports`, not `consumers`,
 * and the platform delivers it from the producer's outbox, after a watermark this scope
 * keeps.
 *
 * `from` is a new, optional key on an old list, and that is safe under version skew, which is
 * the one property this shape had to have. A host that predates it strips `from` and sees a
 * declared LOCAL consume with no handler, which delivers nothing: registration refuses only a
 * handler for an UNdeclared type, never a declaration without one. Keeping the handler out of
 * `consumers` is what keeps that true. Filed there, an old host would register it as a local
 * consumer of the same type name.
 *
 * `delivery` is the receiver's policy for the subscription (K-74, `receiverDelivery`), allowed only
 * beside `from`. It is new, optional and additive in the same way: a host that predates it strips it
 * and delivers under the platform's policy, which is what an undeclared subscription gets anyway.
 */
export const consumedEventRef = eventTypeRef.extend({
  from: verticalSlug.optional(),
  delivery: receiverDelivery.optional(),
});
export type ConsumedEventRef = z.infer<typeof consumedEventRef>;

/**
 * An event this module takes THROUGH A USE (D-89, row 14 step 2): a member of a contract another app
 * offers, from whichever install the tenant's admin bound this one to for that contract. It names
 * the contract and the member, never the app and never the producer's own type, so the consuming
 * code depends on what the contract promises and not on how the offering app spells it.
 *
 * Its handler goes in `ModuleRegistration.imports[use][event]`. The platform delivers an event its
 * producer stamps as that member (`ExportedEvent.offered`), and the handler runs AS THIS APP, as an
 * in-scope consumer does: the default of D-89 Q3, "as the app, without personal data". No
 * `schemaVersion`: the contract's major is the version, and the push holds a use to the bound offer.
 *
 * Its own list, beside `consumes` rather than in it, so no reader of `consumes` can take an entry
 * that names no `from` and no `type` for an in-scope one. A host that predates the list strips it,
 * and then refuses the module, since its handler is under a key the manifest does not declare.
 */
export const usedContractEvent = z
  .object({
    /** The contract, in its canonical `@<owner>/<name>@<major>` spelling. */
    use: z.string().min(1),
    /** The event member of that contract. */
    event: contractMemberName,
  })
  .strict();
export type UsedContractEvent = z.infer<typeof usedContractEvent>;

/**
 * An event type this module lets OTHER verticals of the same tenant receive (#1705).
 *
 * Publishing an event outside the vertical is a decision, so it is declared rather than
 * implied by `emits`. An emitted type that is not listed here never leaves the scope. The
 * producer's OWN running code applies the list when the platform reads its outbox, so a
 * caller asking for an unexported type gets nothing.
 *
 * `readPermission` is the key a receiving vertical's principal (`vertical:<slug>`) must hold
 * at this scope before any event of the type is released to it. It is the same key and the
 * same check as a person's read, which is why it appears in the permission diff beside the
 * roles that hold it.
 *
 * Only instances emitted with `piiClass: 'none'` cross. That is not declared here, because
 * classification is per emit, but it is enforced twice: `eventsExportedBy` refuses a type
 * any declaring operation classifies otherwise, and the export read withholds a classified
 * row whatever its declaration said.
 */
export const eventExport = z.object({
  type: eventType,
  schemaVersion: z.number().int().positive(),
  readPermission: permissionKey,
});
export type EventExport = z.infer<typeof eventExport>;

export const manifestGuard = z.object({
  before: z.string().min(1), // operation name, e.g. 'bike-shop/close-repair'
  predicate: z.string().min(1), // named predicate, e.g. 'protocol/all-signed'
  config: z.record(z.string(), z.unknown()).default({}), // predicate-owned shape
});
export type ManifestGuard = z.infer<typeof manifestGuard>;

// A RECURRING-WORK declaration (#383): "invoke this operation on every live scope
// of mine, on this cadence." The platform sweep enumerates the vertical's live
// scopes and fires the operation under a SYSTEM actor (`{ system: <moduleId> }`),
// never a human — the attribution laundering an out-of-band cron-as-a-person would
// cause is exactly what this exists to end.
//
// `permissions` names the keys the operation checks. They are projected as grants
// to the module's system principal at scope provisioning, so `ctx.check` resolves
// for the schedule the same way it does for anyone else (it stays the single gate),
// AND they land in the reviewable permission diff — widening what a schedule may do
// cannot merge silently. A schedule can do exactly what it declares here, no more.
export const scheduleSpec = z.object({
  operation: z.string().min(1), // 'contract/advance-starts' — a registered module/verb op id
  // How often. Coarse-bounded by the sweep interval (~2 min alarm / ~15 min cron):
  // a schedule can never fire more often than the sweep runs; `everyMinutes` is the floor.
  cadence: z.object({ everyMinutes: z.number().int().positive() }),
  input: z.record(z.string(), z.unknown()).optional(), // static input each run; the op re-parses it
  permissions: z.array(permissionKey).default([]), // what the op checks → system grant + review surface
  // A PURGE HORIZON's schedule (#119), derived by `purgeSchedulesOf` — never written by hand.
  // Present, the sweep does not invoke `operation` once with `input`: it runs it once per entity
  // of `entityType` trashed longer than that entity's `purgeAfterDays`, each in its own
  // transaction, passing only the id. `operation` must be the one the module declares
  // `trashed: 'purges'` for that entity; the host refuses to register anything else. Optional +
  // additive (D-28).
  purge: z.object({ entityType: z.string().min(1) }).optional(),
  // WHICH KIND of schedule this is (#3540, K-69): `cadence` (the default, and every schedule
  // declared before the field) is due again every `everyMinutes`, a stated cost for work whose
  // only trigger is time. `event` is due when the work it acts on says so: the operation that
  // creates that work writes when it is due, in its own transaction (`ctx.scheduleDue`), and
  // every run of this schedule's operation clears the date and writes the next one for the work
  // it leaves. Where the scope's alarm runs due work, that alarm runs it, and a scope with
  // nothing due holds none. `cadence` stays required beside it, and is what an `event` schedule
  // runs on wherever the alarm does not run it (a host without the switch, an older host, a
  // scope whose schedule has not run once under this form), and how long a failed run waits.
  // Optional + additive (D-28). A purge schedule's due date is its trashed rows (#3580), so it
  // ignores this field.
  due: z.enum(['cadence', 'event']).optional(),
});
export type ScheduleSpec = z.infer<typeof scheduleSpec>;

// A FRESHNESS expectation (#1232): "this scope should see a `receipt.landed` at
// least every 24 hours." The declared half of the one alert no error can raise —
// a sync whose failure mode is silence. Evaluated during the scope-side sweep
// pass (the outbox is local there), recorded as a `freshness` sweep-run row, and
// rendered beside schedule health on the app page.
//
// `within.hours`, not minutes, deliberately: a freshness window under an hour is
// a schedule wearing a disguise, and the declaration should read the way the
// alert will ("no receipt.landed in 26h").
export const freshnessSpec = z.object({
  eventType, // 'receipt.landed' — must be in this module's emits ∪ consumes (refined below)
  within: z.object({ hours: z.number().int().positive() }),
});
export type FreshnessSpec = z.infer<typeof freshnessSpec>;

/**
 * The binding namespace the platform injects into a pushed script — `SUBSTRAT_VERSION_ID` —
 * and a vertical therefore never names. Refused in a declared binding (`assertSandboxContract`)
 * and in a declared env var (`envVarSpec` below): a vertical whose config could set a
 * `SUBSTRAT_` value would be speaking for the platform from its own settings form.
 */
export const PLATFORM_BINDING_PREFIX = 'SUBSTRAT_';

/**
 * The response header a control plane lists the platform behaviours it provides in (#1902),
 * comma-separated, on every response — the capability half of the handshake whose version
 * half is `x-substrat-cli-min-version`. A CLI that would omit something on the strength of
 * the platform providing it asks first, and refuses when the plane does not say so: a plane
 * that predates a behaviour stays silent, and silence is never read as yes.
 */
export const PLATFORM_FEATURES_HEADER = 'x-substrat-platform-features';

/** The platform supplies the scope sweeper to a version that declares schedules and brings none (#1902). */
export const PLATFORM_FEATURE_SCOPE_SWEEPER = 'scope-sweeper';
/** Releases are built from persisted source; client-built uploads are retired (D-66). */
export const PLATFORM_FEATURE_SOURCE_BUILDS = 'source-builds';
/**
 * The plane answers `GET /source-builds/toolchain`, the CLI and contracts versions its source builder
 * builds with (#3503). A deploy waiting for the builder its release ships reads this first: a plane
 * that does not say so cannot answer, which is not the same as a builder that is behind.
 */
export const PLATFORM_FEATURE_SOURCE_BUILDER_TOOLCHAIN = 'source-builder-toolchain';

/**
 * The names the platform's scope sweeper takes in an upload (#1902): its Durable Object class
 * and binding — the ones the template and the hosted demos used by hand, so a vertical that
 * drops its own keeps the same namespace — and the var that tells `mountPlatformSurface` the
 * roster is its to keep. Here, in the one package every side imports, so the push's check, the
 * control plane's decision and the uploader cannot spell them differently.
 */
export const PLATFORM_SWEEPER_CLASS = 'SweeperDO';
export const PLATFORM_SWEEPER_BINDING = 'SWEEPER';
export const PLATFORM_SWEEPER_VAR = 'SUBSTRAT_SCOPE_SWEEPER';

/**
 * The `Symbol.for` key vertical-host's `mountPlatformSurface` registers the vertical's scope
 * host under (`registerScopeSweepHost`), which is the host the platform's sweeper runs (#1902).
 * A bundle with no copy of it has a vertical-host that predates the registration, or mounts no
 * `mountPlatformSurface`, so a supplied sweeper would have no host and no roster: the control
 * plane refuses to supply one to it (#1646). vertical-host spells it out, since that file
 * imports nothing; control-plane-api's `platform-entry.test.ts` holds the two equal.
 */
export const PLATFORM_SWEEP_HOST_KEY = 'substrat.scope-sweep-host';

/**
 * #3540: the `Symbol.for` key `mountPlatformSurface` ALSO registers the vertical's scope host under,
 * for the vertical's own scope object: its due alarm runs the scope's work due by event through that
 * host's door, rather than asking the deployment's scope sweeper to. A key of its own, and not
 * {@link PLATFORM_SWEEP_HOST_KEY}, because adapter-cloudflare's scope object reads it and is in
 * every bundle, and the control plane judges by that key's presence whether a bundle registers a
 * host for the sweeper it would supply (#1646).
 */
export const SCOPE_DUE_HOST_KEY = 'substrat.scope-due-host';

/**
 * K-69 (#3540): the key a scope keeps its owed visit to itself under, and the mark of a bundle whose scopes need
 * no sweeper: with none bound, each does all of its recurring work from its own alarm. A string literal every
 * build keeps, read by the control plane as `PLATFORM_SWEEP_HOST_KEY` is.
 */
export const PLATFORM_SELF_VISIT_MARK = 'substrat:self-visit';

/**
 * K-74, A5 (#3471): the names the platform's delivery broker takes in an upload, beside the
 * sweeper's. The class is a small platform module that forwards to the broker the vertical's own
 * `defineScopeDO` registers under {@link PLATFORM_DELIVERY_BROKER_KEY}, so a scope and its broker
 * always run one kernel. The binding is the name a scope looks its broker up by.
 */
export const PLATFORM_BROKER_CLASS = 'SubstratDeliveryBrokerDO';
export const PLATFORM_BROKER_BINDING = 'SUBSTRAT_DELIVERY_BROKER';
/** The `Symbol.for` key adapter-cloudflare's `defineScopeDO` registers its broker class under. */
export const PLATFORM_DELIVERY_BROKER_KEY = 'substrat.delivery-broker';
/**
 * K-74, G (#3473): the name of the scope object's method that hands an intent with no commit behind
 * it to the broker, a sweeper's report among them (#4281, adapter-cloudflare 0.255.0). A bundle that
 * carries it has scopes whose sweeper reports reach their broker; the push route reads it as it reads
 * {@link PLATFORM_DELIVERY_BROKER_KEY}. A method's name survives minification. adapter-cloudflare's
 * suite holds its scope object to this name.
 */
export const PLATFORM_BROKER_SWEEP_HANDOFF_MARK = 'handOffPlatformIntent';

/**
 * The text a kernel scope object carries in every build: the DDL that creates the spine's outbox, a string a bundler keeps whole.
 * adapter-cloudflare carries it from its first release (0.2.0) to the current one, so a bundle with a kernel scope always has it.
 * It is the CREATE statement and not the table's name: the host libraries an app without a scope still links (`vertical-host`)
 * read `_substrat_outbox` in a query, and only a scope object creates it. Read off what is uploaded, never from what a manifest
 * says of itself. Where it errs, it errs towards "a kernel scope": any bundle that creates the table counts.
 */
export const KERNEL_SCOPE_MARK = 'CREATE TABLE IF NOT EXISTS _substrat_outbox';

/**
 * The mark as it is searched for: both sides are lower-cased with every whitespace run (and a `\n`, `\t` or `\r` escape in a
 * string literal) read as one space, so a reformatted or lower-case statement is still found. The match is a PREFIX on purpose: the
 * kernel's own `_substrat_outbox_pruned` table matches too, and every error here leans towards "a kernel scope", the safe side.
 */
const MARK_NORMALISED = KERNEL_SCOPE_MARK.toLowerCase().replace(/\s+/g, ' ');

/** One module of an upload, as {@link kernelScopeOf} reads it. */
export interface UploadedModule {
  name: string;
  contentType: string;
  content: Uint8Array;
}

/**
 * Whether an upload carries a kernel scope: `true` (the mark is in some module), `false` (every module was read and none has it) or
 * `unknown` (a module is not plain text it can read, or none was readable: in doubt, refuse). Every module is read, not only the
 * entry: split chunks, dynamic imports and a supervised scope's facet text too. `skip` names the platform's own modules, which are
 * not the app's. A mark written as `\x5f`/`\u005f` escapes, or split as `"_substrat_"+"outbox"`, is found; one built at run time
 * from pieces a variable joins is not (a bundler constant-folds the literal forms, so it does not meet them in practice).
 */
export function kernelScopeOf(
  modules: readonly UploadedModule[],
  skip: ReadonlySet<string> = new Set(),
): { kernelScope: true } | { kernelScope: false } | { kernelScope: 'unknown'; why: string } {
  const decoder = new TextDecoder();
  const unreadable: string[] = [];
  let read = 0;
  for (const m of modules) {
    if (skip.has(m.name)) continue;
    const textual =
      m.contentType.includes('javascript') || m.contentType.startsWith('text/') || m.contentType === 'application/json' || /\.(m?js|cjs|json|txt)$/.test(m.name);
    if (!textual) {
      unreadable.push(m.name);
      continue;
    }
    read++;
    const text = decoder
      .decode(m.content)
      .replace(/\\x([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
      .replace(/["'`]\s*\+\s*["'`]/g, '')
      .replace(/\\[nrt]/g, ' ')
      .replace(/\s+/g, ' ')
      .toLowerCase();
    if (text.includes(MARK_NORMALISED)) return { kernelScope: true };
  }
  if (unreadable.length > 0) return { kernelScope: 'unknown', why: `${unreadable.slice(0, 3).join(', ')} is a binary module (wasm or bytes), not text the platform can read, so it cannot tell whether it holds a kernel scope` };
  if (read === 0) return { kernelScope: 'unknown', why: 'the upload holds no module the platform can read' };
  return { kernelScope: false };
}
/**
 * K-69 (#3540): the name of the scope object's method that takes the outbox prune over from the pass
 * under a hand-over the pass grants (`LAKE_PASS_NET=on`). A bundle that carries it has scopes that can
 * prune their own outbox from their alarm; the push route records it (`platformLakePruneHandOff`) as it
 * records {@link PLATFORM_BROKER_SWEEP_HANDOFF_MARK}. A method's name survives minification.
 * adapter-cloudflare's suite holds its scope object to this name.
 */
export const PLATFORM_LAKE_PRUNE_HANDOFF_MARK = 'takeOutboxPruneHandOff';
/**
 * K-74: the name of the scope object's method that asks the control plane for its outbox prune from its own
 * alarm (`askOutboxPrune`), instead of waiting for the pass to hand it over. A bundle that carries it has
 * scopes that ask; the push route records it (`platformLakePruneAsk`). It is not the hand-over's mark
 * ({@link PLATFORM_LAKE_PRUNE_HANDOFF_MARK}): a version with the hand-over and no ask must stay in the pass's
 * visits. A method's name survives minification; adapter-cloudflare's suite holds its scope object to this name.
 */
export const PLATFORM_LAKE_PRUNE_ASK_MARK = 'askOutboxPrune';
/**
 * D-90 (§5): a name the kernel's peer receiver (`peerIntentReceiver`) has carried since a broker sees a
 * queued peer call to its end by itself (kernel 0.307.0): it waits out a hold and a running process, and
 * names a call it hands back. The push route records a bundle that carries it (`platformBrokerPeerFinish`).
 * A property's name survives minification; the kernel's suite holds the receiver to this one.
 */
export const PLATFORM_BROKER_PEER_FINISH_MARK = 'heldWaitMs';
/**
 * D-90 (§5): the field a scope sends with its one ask as it goes live, saying that the queued peer calls it
 * held before are handed to its broker too, so no drain is their way. A bundle that carries it has such
 * scopes; the push route records it (`platformBrokerPeerHandOver`). The scope object and the control plane both
 * spell the field by this constant.
 */
export const PLATFORM_BROKER_PEER_HANDOVER_MARK = 'peerCallsHandedOver';
/**
 * K-69 (#3540): the name of the scope object's method that lets its alarm have the outbox prune, by the pass's
 * hand-over or by its own ask, only once that alarm has judged a prune with the subscribers it has now. The push
 * route records it (`platformLakePruneJudged`), and the platform gives no prune to a version without it: an older
 * bundle would take one for an app that was never compared. A method's name survives minification;
 * adapter-cloudflare's suite holds its scope object to this name.
 */
export const PLATFORM_LAKE_PRUNE_JUDGED_MARK = 'outboxPruneNotJudged';
/**
 * D-85 (#3752): the names the platform's pass box takes in an upload. The class is a Durable Object
 * that starts a container for one detached job pass; the entrypoint is the door that container
 * reaches at `run.substrat.internal`, which forwards to the vertical's own scope host, so the pass
 * runs against the kernel the vertical shipped. The binding is the name the launcher finds its box
 * by, and the module is the one `substrat push` writes into the bundle: each container-placed job's
 * placement and bundled code.
 */
export const PLATFORM_PASS_BOX_CLASS = 'SubstratPassBox';
export const PLATFORM_PASS_DOOR_ENTRYPOINT = 'SubstratPassDoor';
/** D-86: the entrypoint every other request a pass's container makes is judged by, as a public read. */
export const PLATFORM_PASS_EGRESS_ENTRYPOINT = 'SubstratPassEgress';
/** D-86: the plain-text binding the uploader writes the platform's base domains into, for the pass box. */
export const PLATFORM_DOMAINS_VAR = 'SUBSTRAT_PLATFORM_DOMAINS';
export const PLATFORM_PASSES_BINDING = 'SUBSTRAT_PASSES';
export const PLATFORM_PASSES_MODULE = 'substrat-passes.js';
/**
 * The `Symbol.for` key {@link PLATFORM_PASSES_MODULE} publishes its jobs under, when the entry
 * imports it: `{ [job]: { placement: ContainerPlacement, source: string } }`.
 */
export const PLATFORM_PASS_JOBS_KEY = 'substrat.container-pass-jobs';
/**
 * Track B (#3466): the names a supervised scope's facet takes in an upload. `substrat push` writes
 * the facet, packaged from the versions the vertical pins, into the bundle as a Text module under
 * {@link PLATFORM_SCOPE_FACET_MODULE}: inert text the script never runs. The uploader binds the
 * Worker Loader the supervisor loads it through as {@link PLATFORM_SCOPE_LOADER_BINDING}, and its
 * entry imports the text and publishes it under {@link PLATFORM_SCOPE_FACET_KEY}, where
 * adapter-cloudflare's `scopeFacetCodeFrom` reads it. Not as a var: a deployed var holds 5 KB, and a
 * facet carries the kernel.
 */
export const PLATFORM_SCOPE_FACET_MODULE = 'substrat-scope-facet.txt';

/**
 * The class name of the scope supervisor in an app that runs it beside the object form (#3466,
 * `substrat.entry.scopes: "new-supervised"`): what the generated entry exports, the CLI declares and
 * the cost ledger reads a billed object's class as.
 */
export const SUPERVISED_SCOPE_CLASS = 'SupervisedScopeDO';
export const PLATFORM_SCOPE_LOADER_BINDING = 'SCOPE_LOADER';
/** The `Symbol.for` key the platform entry publishes a supervised scope's facet text under. */
export const PLATFORM_SCOPE_FACET_KEY = 'substrat.scope-facet';
/**
 * The plane uploads a bundle carrying {@link PLATFORM_SCOPE_FACET_MODULE} with its loader (#3466).
 * Behind a switch the plane is deployed with, off by default: a plane that does not list it refuses
 * such a bundle, and `substrat push` refuses a supervised entry before it uploads anything.
 */
export const PLATFORM_FEATURE_SCOPE_FACET = 'scope-facet';
/**
 * The platform's build reads `substrat.handWrittenEntry.scopes`, the same opt-in for an app whose worker
 * entry is written by hand. Listed behind the switch of {@link PLATFORM_FEATURE_SCOPE_FACET}, and a name of
 * its own: a platform from before the declaration would build that app without its second scope class and
 * say nothing, so `substrat push` asks for this one before it uploads.
 */
export const PLATFORM_FEATURE_HAND_WRITTEN_SCOPES = 'hand-written-scopes';
/**
 * Track B (#3466, scope-facets.md §8): the names a supervised delivery broker's facet takes in an
 * upload. A release whose entry declares `substrat.entry.broker: "supervised"` carries the packaged
 * broker (`bundleBrokerFacet`, from the adapter-cloudflare and kernel the app pins) as a Text module
 * under {@link PLATFORM_BROKER_FACET_MODULE}, and registers the broker's supervisor under
 * {@link PLATFORM_DELIVERY_BROKER_KEY}, so the class the platform supplies ({@link PLATFORM_BROKER_CLASS})
 * forwards to the supervisor rather than to a broker object. The platform entry publishes the text under
 * {@link PLATFORM_BROKER_FACET_KEY}, where adapter-cloudflare's `brokerFacetCodeFrom` reads it.
 */
export const PLATFORM_BROKER_FACET_MODULE = 'substrat-broker-facet.txt';
/** The `Symbol.for` key the platform entry publishes a supervised broker's facet text under. */
export const PLATFORM_BROKER_FACET_KEY = 'substrat.broker-facet';
/**
 * The `Symbol.for` key adapter-cloudflare's `registerSupervisedDeliveryBroker` sets when it keeps a
 * broker that holds rows as an object (`keepObjectBrokers`, an entry declaring `scopes: "new-supervised"`
 * beside `broker: "supervised"`). The push route reads it from the bundle's text: a two-class release
 * without it would run every broker through the supervisor, whose fence refuses each one holding rows.
 */
export const PLATFORM_BROKER_TWO_FORMS_KEY = 'substrat.broker-two-forms';
/**
 * The plane uploads a bundle carrying {@link PLATFORM_BROKER_FACET_MODULE} (#3466). Listed behind the
 * same switch as {@link PLATFORM_FEATURE_SCOPE_FACET}: a supervised broker runs only beside supervised
 * scopes, and loads its facet through the same Worker Loader.
 */
export const PLATFORM_FEATURE_BROKER_FACET = 'broker-facet';
/**
 * 25d, alternative A (scope-facets.md §9): the names an app's routes facet takes in an upload. A release
 * whose scopes are supervised may carry its routes and door modules as a Text module under
 * {@link PLATFORM_ROUTES_FACET_MODULE}, which the platform's own routes module loads through the scope
 * facet's Worker Loader, an isolate per (release, tenant, app), for each request the router asserted.
 * The handles the routes facet holds are that module's entrypoints, {@link PLATFORM_ROUTES_LIVE_ENTRYPOINT}
 * and {@link PLATFORM_ROUTES_DOOR_ENTRYPOINT}, their props pinning the asserted tenant (and its way out,
 * {@link PLATFORM_ROUTES_EGRESS_ENTRYPOINT}, when the egress gate is switched on); what they answer
 * is what the app's entry registers under {@link PLATFORM_ROUTES_DOOR_KEY}. The platform's module
 * publishes the door hooks' way into the same isolate under {@link PLATFORM_ROUTES_HOOKS_KEY}.
 */
export const PLATFORM_ROUTES_FACET_MODULE = 'substrat-routes-facet.txt';
/** The `Symbol.for` key the app's entry registers the platform's side of the routes handles under. */
export const PLATFORM_ROUTES_DOOR_KEY = 'substrat.routes-door';
/** The `Symbol.for` key the platform's routes module publishes its loader of the app's door hooks under. */
export const PLATFORM_ROUTES_HOOKS_KEY = 'substrat.routes-hooks';
/** The live-read handle's entrypoint, a fetcher: a WebSocket does not cross RPC. */
export const PLATFORM_ROUTES_LIVE_ENTRYPOINT = 'SubstratRoutesLive';
/** The door handle's entrypoint, RPC. */
export const PLATFORM_ROUTES_DOOR_ENTRYPOINT = 'SubstratRoutesDoor';
/**
 * The routes' way out, a fetcher: the routes facet's `globalOutbound` when the deployment points its
 * facets at the egress gate (`SUBSTRAT_FACET_EGRESS=gate`, with the gate bound). Its props pin the
 * asserted tenant, which it writes into every call as the claimed tenant, over whatever the routes wrote.
 */
export const PLATFORM_ROUTES_EGRESS_ENTRYPOINT = 'SubstratRoutesEgress';
/**
 * A supervised scope's way out (#3466, §8 of the target architecture), a fetcher: the platform entry
 * exports it for a release carrying {@link PLATFORM_SCOPE_FACET_MODULE}, and the scope's supervisor makes
 * it the facet's `globalOutbound` when the deployment points its facets at the egress gate
 * (`SUBSTRAT_FACET_EGRESS=gate`, with the gate bound). Its props pin the tenant the supervisor pinned,
 * which it writes into every call as the claimed tenant, over whatever the facet wrote. adapter-cloudflare's
 * `FACET_EGRESS_ENTRYPOINT` is the same name.
 */
export const PLATFORM_FACET_EGRESS_ENTRYPOINT = 'SubstratFacetEgress';
/**
 * The variable a script's supervisor reads to point its facets at the egress gate, and the value that
 * does (adapter-cloudflare's `FACET_EGRESS_GATE`). The uploader writes it only on a release carrying a
 * scope facet, of an app the control plane names, where the gate is bound with the version's declared hosts.
 */
export const PLATFORM_FACET_EGRESS_VAR = 'SUBSTRAT_FACET_EGRESS';
export const PLATFORM_FACET_EGRESS_GATE = 'gate';
/**
 * The plane uploads a bundle carrying {@link PLATFORM_ROUTES_FACET_MODULE}. Behind a switch of its own,
 * off everywhere: a plane that does not list it refuses such a bundle.
 */
export const PLATFORM_FEATURE_ROUTES_FACET = 'routes-facet';
/**
 * The plane uploads a release whose main module is the platform's own host (RFC §6.4, scope-facets.md §9):
 * a bundle carrying {@link PLATFORM_HOST_MODULE} as its entry and the app's declarations as data. Behind a
 * switch of its own, off everywhere: a plane that does not list it refuses such a bundle.
 */
export const PLATFORM_FEATURE_PLATFORM_HOST = 'platform-host';

/** Why a vertical's sweeper wiring cannot work, as {@link sweeperConflict} reads it. */
export type SweeperConflict =
  /** It exports its own sweeper class(es), and no Durable Object binding names one. */
  | { kind: 'own-unbound'; own: readonly string[] }
  /** It exports none, and binds the platform's binding name to something else. */
  | { kind: 'binding-taken' }
  /** It exports none, and binds the platform's class name under another binding. */
  | { kind: 'class-taken' };

/**
 * The one rule both the push (`substrat push`, `lint:schedule-sweeper`) and the control plane
 * judge a vertical's sweeper wiring by (#1902) — each words the answer for its own reader, and
 * neither can judge it differently. `own` is the worker entry's own `defineScopeSweeperDO`
 * classes; `boundClassNames` the Durable Object classes its config binds, `boundBindingNames`
 * every binding name it declares. `null` when the wiring works: an own sweeper that is bound,
 * or none and the platform's names free.
 */
export function sweeperConflict(
  own: readonly string[],
  wiring: { boundClassNames: readonly (string | undefined)[]; boundBindingNames: readonly string[] },
): SweeperConflict | null {
  if (own.length > 0) {
    return own.some((c) => wiring.boundClassNames.includes(c)) ? null : { kind: 'own-unbound', own };
  }
  if (wiring.boundBindingNames.includes(PLATFORM_SWEEPER_BINDING)) return { kind: 'binding-taken' };
  if (wiring.boundClassNames.includes(PLATFORM_SWEEPER_CLASS)) return { kind: 'class-taken' };
  return null;
}

// A single declared environment variable — the config a deployment must provide,
// self-describing so a host/console can render a settings form (placeholder +
// description) and validate the required keys before deploy. `secret: true` marks a
// value that is write-only in the UI and delivered as a secret, never echoed back.
export const envVarSpec = z.object({
  key: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]*$/) // ADMIN_PASSWORD
    .refine((k) => !k.startsWith(PLATFORM_BINDING_PREFIX), {
      message: `the '${PLATFORM_BINDING_PREFIX}' namespace is the platform's — these names are injected at deploy, never declared`,
    }),
  label: z.string().optional(), // "Admin password" — falls back to the key
  description: z.string().min(1), // shown under the field
  placeholder: z.string().optional(), // "at least 8 characters"
  kind: z.enum(['model', 'count']).optional(), // 'model': a priced model from the platform catalog; 'count': a whole number from 0
  required: z.boolean().default(false),
  secret: z.boolean().default(false), // masked + write-only + delivered as a secret
  /** A non-secret per-install value may be re-delivered to a preview on every push. */
  previewCarry: z.boolean().optional(), // absent = off; secrets may never opt in
  default: z.string().optional(), // non-secret default, prefilled
  group: z.string().optional(), // "Bootstrap" · "Email" — form sectioning
}).refine((spec) => !spec.secret || !spec.previewCarry, {
  message: 'a secret setting cannot carry to previews',
  path: ['previewCarry'],
}).refine((spec) => spec.kind !== 'model' || !spec.previewCarry, {
  message: 'a model setting cannot carry to previews',
  path: ['previewCarry'],
});
export type EnvVarSpec = z.infer<typeof envVarSpec>;

/**
 * A `kind: 'count'` setting's value (#2773): a whole number from 0 in plain digits (at most nine, no sign,
 * no leading zero), trimmed. Null for anything else, which a reader treats as the strictest reading of
 * its setting, never as no value, and which a write refuses (`refuseMalformedCounts`).
 */
export function countOf(value: string): number | null {
  const text = value.trim();
  return /^(0|[1-9][0-9]{0,8})$/.test(text) ? Number(text) : null;
}

/** The built-in issuer predates capability declarations. A private name alone carries no contract. */
export function usesInstallerSetup(slug: string, provides?: readonly string[], envSpec?: readonly { key: string }[]): boolean {
  return slug === 'auth-server' || (slug.endsWith('/auth-server') && !!provides?.includes('oidc-issuer') &&
    ['ADMIN_EMAIL', 'ADMIN_PASSWORD'].every((key) => envSpec?.some((field) => field.key === key)));
}


/**
 * A named capability a vertical **provides** or **requires** (e.g. `oidc-issuer`), wired
 * tenant-side through the connection store (marketplace-publish.md §4). Lowercase kebab.
 * Identity is per-tenant, so one provider (an auth-server) serves all a tenant's requiring
 * verticals — the connection binds them, nothing is bundled into a consumer's manifest.
 */
export const capability = z.string().regex(/^[a-z][a-z0-9-]*$/);
export type Capability = z.infer<typeof capability>;

/** The runtime resolution of an `envSpec` against a raw environment. */
export interface ResolvedEnv {
  /** Each declared key → its value (from `raw`, else the spec's `default`). */
  values: Record<string, string | undefined>;
  /** Declared `required` keys that resolved to nothing — a deploy misconfiguration. */
  missingRequired: string[];
}

/**
 * Resolve a declared `envSpec` against a raw environment (a Worker `env`, `process.env`, …).
 * Reads ONLY the declared keys, so the manifest is the single source of what an app consumes
 * (a key it doesn't declare, it doesn't read); applies each spec `default`; and reports absent
 * `required` keys. Never throws — the caller decides whether a missing required key is fatal
 * (a hosted vertical may have a per-scope fallback), and the config form is where a bad deploy
 * is blocked. Non-string raw values (e.g. a binding) are ignored — the spec covers string config.
 *
 * This reads DEPLOYMENT-WIDE config only: env-spec defaults ride as worker bindings shared by
 * every install of one serving script, so this can never see a per-install override saved in the
 * dashboard Env tab. A hosted vertical that has per-instance settings must use
 * `resolveScopedEnvSpec`, passing the config delivered to that scope.
 */
export function resolveEnvSpec(spec: EnvVarSpec[], raw: Record<string, unknown>): ResolvedEnv {
  const values: Record<string, string | undefined> = {};
  const missingRequired: string[] = [];
  for (const s of spec) {
    const rawVal = raw[s.key];
    const v = typeof rawVal === 'string' && rawVal !== '' ? rawVal : s.default;
    values[s.key] = v;
    if (s.required && (v === undefined || v === '')) missingRequired.push(s.key);
  }
  return { values, missingRequired };
}

/**
 * Resolve a declared `envSpec` for ONE hosted instance: the deployment environment
 * overlaid with the per-scope config DELIVERED to that instance (the dashboard Env tab →
 * `/internal/configure`). Precedence is **delivered > env > default** — a per-install
 * override wins over the deployment-wide binding (which for a hosted vertical typically
 * just carries the manifest `default:`), which wins over the declared default.
 *
 * This is the read half a hosted vertical needs and `resolveEnvSpec(env)` alone cannot
 * give: env-spec defaults ride as worker bindings, shared by every install of one serving
 * script, so a per-install setting can only arrive through the per-scope delivery channel
 * and MUST be overlaid here — reading `env` alone always yields the shared default (the
 * silent-defaults bug). `delivered` is the vertical's OWN per-scope config map: it owns
 * the store (a DO row set, a table) and reads it back keyed by scope; the platform never
 * sees it. This function is the pure merge over that map, so it stays dependency-free and
 * each vertical supplies `delivered` however it stores config. Only DECLARED keys are read
 * (the manifest stays the allow-list — a stray delivered key never reaches the app), an
 * empty/absent delivered value is not an override (keeps env/default, matching
 * `resolveEnvSpec`), and `missingRequired` reflects the overlaid values.
 */
export function resolveScopedEnvSpec(
  spec: EnvVarSpec[],
  raw: Record<string, unknown>,
  delivered: Record<string, string | undefined>,
): ResolvedEnv {
  const values = { ...resolveEnvSpec(spec, raw).values };
  const missingRequired: string[] = [];
  for (const s of spec) {
    const d = delivered[s.key];
    if (typeof d === 'string' && d !== '') values[s.key] = d;
    if (s.required && (values[s.key] === undefined || values[s.key] === '')) missingRequired.push(s.key);
  }
  return { values, missingRequired };
}

/**
 * The setting a vertical on `@substrat-run/vertical-auth` declares to choose its deployment
 * default sign-in. Declaring it is what says the vertical's sign-in is that package's: an
 * OIDC-only vertical runs no credential store of its own, so without a delivered issuer, or
 * this setting naming `oidc` with an `OIDC_ISSUER`, nobody can sign in.
 */
export const SIGN_IN_PROVIDER_SETTING = 'AUTH_PROVIDER';

/**
 * Whether an installed app can sign anyone in, as its configuration decides it (#3462).
 *
 * `unconfigured` is the state that used to look healthy: the app serves its pages, and every
 * sign-in answers an error. It is an unmet required setting, though no single declared key is
 * `required`, because either of two settings meets it. `not-applicable` is a vertical that does
 * not declare {@link SIGN_IN_PROVIDER_SETTING}: its sign-in is its own, and nothing here can
 * judge it.
 */
export type SignInSetup =
  | { state: 'configured' }
  | { state: 'unconfigured'; reason: string; remedy: string }
  | { state: 'not-applicable' };

/**
 * Stands in for a secret setting's value in `signInSetupOf`'s `delivered` map: a secret is never
 * read back, and whether it is set is all the judgement needs.
 */
export const SECRET_SETTING_PRESENT = '(set)';

/** What an unconfigured app's owner does about it, in the dashboard's words. */
export const SIGN_IN_SETUP_REMEDY =
  "Pick an issuer under Settings → Identity (your team's Auth Server, or an external OIDC issuer), or set OIDC issuer under Settings → Environment.";

/**
 * Judge one install's sign-in setup from its configuration, the way the running app selects
 * its provider (`selectAuthProvider` in `@substrat-run/vertical-auth`, whose suite pins the two
 * together): a delivered `substrat:auth` choice naming an issuer and a client first; then the
 * declared settings, delivered over the declared default.
 *
 * `delivered` is the install's per-scope config as its author stores it. The deployment's own
 * bindings are not read: for a hosted vertical they carry only the declared defaults, which
 * `resolveScopedEnvSpec` already applies.
 *
 * `issuerRefusal` is the running app's own issuer rule (`issuerRefusal` in
 * `@substrat-run/oidc-rp/discovery`), passed in so this package takes no dependency on it. With
 * it, an issuer the app would refuse (not https, or not a valid issuer identifier) reads
 * `unconfigured`: the app answers every sign-in with a 503 there, exactly as with no issuer.
 * Without it, such an issuer reads `configured`, as before. A secret `OIDC_ISSUER` arrives as
 * {@link SECRET_SETTING_PRESENT}, whose value cannot be judged, so it is never refused here.
 */
export function signInSetupOf(input: {
  /** The declared settings; only each key and its default are read. */
  envSpec: ReadonlyArray<Pick<EnvVarSpec, 'key' | 'default'>>;
  delivered: Record<string, string | undefined>;
  /** The delivered `substrat:auth` choice, or null when none is. */
  identity: { issuer?: string | undefined; clientId?: string | undefined } | null;
  /** Why the running app would refuse `issuer`, or null when it would accept it. */
  issuerRefusal?: (issuer: string) => string | null;
}): SignInSetup {
  if (!input.envSpec.some((s) => s.key === SIGN_IN_PROVIDER_SETTING)) return { state: 'not-applicable' };
  const refused = (issuer: string): SignInSetup | null => {
    const why = issuer === SECRET_SETTING_PRESENT ? null : (input.issuerRefusal?.(issuer) ?? null);
    return why === null
      ? null
      : {
          state: 'unconfigured',
          reason: `Sign-in is not configured: the app refuses its issuer ${issuer} (${why}), so every sign-in fails.`,
          remedy: SIGN_IN_SETUP_REMEDY,
        };
  };
  if (input.identity) {
    if (input.identity.issuer && input.identity.clientId) return refused(input.identity.issuer) ?? { state: 'configured' };
    return {
      state: 'unconfigured',
      reason: 'Sign-in is not configured: the identity choice names no issuer or no client.',
      remedy: SIGN_IN_SETUP_REMEDY,
    };
  }
  // `resolveScopedEnvSpec`'s precedence over an empty environment: a delivered value, else the default.
  const setting = (key: string): string | undefined =>
    input.delivered[key] || input.envSpec.find((s) => s.key === key)?.default || undefined;
  const issuer = setting('OIDC_ISSUER');
  if (setting(SIGN_IN_PROVIDER_SETTING) === 'oidc' && issuer) return refused(issuer) ?? { state: 'configured' };
  return {
    state: 'unconfigured',
    reason: 'Sign-in is not configured: no issuer is chosen, and this app has no sign-in of its own, so every sign-in fails.',
    remedy: SIGN_IN_SETUP_REMEDY,
  };
}

/**
 * An entity type a module declares (#1869): the `entityRelations` edges `ctx.link` writes as
 * `<type>:<id>`, the targets whose reads are checked per entity, and every other manifest
 * position naming one. A kernel namespace in any case (`scope`, `Scope`, …) is refused here,
 * so a module finds out when it registers rather than at its first `ctx.link`.
 * The same names `entityObjectRef` refuses at write time (`RESERVED_NAMESPACES`).
 */
export const declaredEntityType = z
  .string()
  .min(1)
  .refine((t) => !isKernelNamespace(t), {
    error: (iss) => `'${String(iss.input)}' is a kernel namespace (in any case), not an entity type`,
  });

export const moduleManifest = z.object({
  id: moduleId, // '@substrat-run/engine-workorder'
  version: semverVersion,
  kernelContract: z.string().min(1), // semver range of the kernel API it targets
  permissions: z.array(permissionDeclaration),
  events: z.object({
    // #3488: each entry may carry the sender's `delivery` (ordering key, time to live, repeat-safe).
    // Optional and additive (D-28): every earlier manifest parses unchanged and declares none.
    emits: z.array(emittedEventRef),
    // Star topology: in-scope consumes name TYPES, never sibling modules (D-19). A `from`
    // entry names a VERTICAL, not a module: another team's deployed code, reached only
    // through what it chose to export (#1705).
    consumes: z.array(consumedEventRef),
    // #1705: what other verticals of the same tenant may receive. Optional and additive
    // (D-28): every earlier manifest parses unchanged and exports nothing.
    exports: z.array(eventExport).optional(),
    // D-89 (row 14 step 2): events taken through a use, by contract and member. Optional and
    // additive (D-28). See `usedContractEvent`.
    uses: z.array(usedContractEvent).optional(),
  }),
  migrations: z.object({
    journalDir: z.string().min(1), // Drizzle journal location within the package
    compatibleFrom: z.string().min(1), // skew window: oldest schema this code tolerates
  }),
  // Entity types this module exposes to attachment (#473). CONSUMED by the kernel's
  // attachment surface (`ScopeHost.attachments`): an upload is accepted only for a
  // declared entityType, a read is gated by `readPermission` (proof path included, and
  // per-entity — entity-narrowed grants resolve through the same evaluator as ctx.check).
  attachmentTargets: z.array(
    z.object({
      entityType: declaredEntityType,
      readPermission: permissionKey, // attachment access checks the owning entity's key
      // The mutation gate (upload/remove). Optional + additive (D-28): absent, mutations
      // check `readPermission` — the pre-#473 declarations keep parsing and get the
      // conservative-enough default; an engine tightens it by declaring one.
      writePermission: permissionKey.optional(),
      // A key that may REMOVE an attachment but not upload one (#3434). A remove is admitted
      // by the write gate above OR by this key, whoever asks: a retention schedule can then
      // delete a file without holding the uploader's key. Declared `holder: 'system'` on its
      // permission entry, it is a key no person can hold. Optional + additive (D-28): absent,
      // a remove checks the write gate alone, as it always has.
      removePermission: permissionKey.optional(),
      // Opt-in to `ctx.attachments.mintUploadUrl` for this target, and the policy a link
      // redeemed against it is held to. Optional + additive (D-28): absent, a mint on this
      // entity type is refused and every existing declaration parses unchanged.
      uploadLinks: uploadLinkPolicy.optional(),
    }),
  ),
  // #4315 (source-item-presign.md §4.2): which key reads a file-source connector's items whose bytes
  // stay at the customer's storage, and on which of this module's entities. CONSUMED by
  // `ctx.sourceItems.mintRead`, which refuses a provider with no entry, checks the key on the entity
  // as the caller, and is checked again as the minter when the platform redeems the proof. Rendered
  // into PERMISSIONS.md, so a new or widened source read is a reviewed permission diff. Optional and
  // additive (D-28): absent, no read link can be minted, and every earlier manifest parses unchanged.
  sourceReads: z.array(sourceReadDeclaration).max(8).optional(),
  // #4315 (source-item-presign.md §5.3): which key uploads a file straight to a file-source
  // connector's storage, on which of this module's entities (the folder the file goes under), how
  // large, and which types. CONSUMED by `ctx.sourceItems.mintUpload` and `continueUpload`, which
  // refuse a provider with no entry and check the key on the entity as the caller on every step; the
  // key is checked again as the minter when the platform redeems each proof. Rendered into
  // PERMISSIONS.md, so a new or widened upload door is a reviewed permission diff. Reading never
  // implies writing. Optional and additive (D-28): absent, no upload can be started.
  sourceWrites: z.array(sourceWriteDeclaration).max(8).optional(),
  // Entity types whose CHANGES this module is willing to announce on a live read
  // (#938). CONSUMED by the hosted host's live-read surface: after an operation
  // commits, every event about a declared entityType is offered to each subscriber
  // and delivered only if that subscriber passes `readPermission` ON THAT ENTITY —
  // the same per-entity walk `ctx.check(key, entityRef)` makes, through the same
  // evaluator, so an entity-narrowed grant decides a push exactly as it decides a read.
  //
  // Declared rather than derived, and FAIL-CLOSED: an event about an entity type with
  // no entry here reaches nobody. A live channel is a read surface, and the failure
  // mode of getting it wrong is a row announced to somebody who may not see it — so
  // the absence of a declaration must mean silence, never "announce it to everyone".
  // That also keeps the surface opt-in per entity type: a module says which of its
  // entities are watchable, the way `attachmentTargets` says which are attachable.
  //
  // Optional + additive (D-28): every manifest written before #938 keeps parsing and
  // announces nothing, which is exactly the behaviour it had.
  liveTargets: z
    .array(
      z.object({
        entityType: declaredEntityType,
        // Deliberately the same shape and the same word as `attachmentTargets` above:
        // both are "the owning entity's read key", resolved per entity. A separate
        // field rather than a reuse of that one, because the two answer different
        // questions — "may bytes hang off this" and "may a change to this be watched" —
        // and a module must be able to say yes to one without the other.
        readPermission: permissionKey,
      }),
    )
    .optional(),
  // Declared entity parent edges, e.g. workorder → facility. Permission flows
  // along these in the tuple evaluator's fixed algebra (design doc §4.2 rule 3,
  // depth-capped) — how entity-narrowed grants resolve.
  entityRelations: z
    .array(
      z.object({
        entityType: declaredEntityType, // 'workorder'
        parentType: declaredEntityType, // 'facility'
      }),
    )
    .optional(),
  // MANIFEST-DECLARED OPERATION GUARDS (engine-protocol.md §6, kernel-design
  // open question 11, milestone C). A guard is an UNCONDITIONAL pre-condition
  // on a registered OPERATION: the kernel resolves `predicate` (a named
  // predicate contributed by some registered module) and runs it inside the
  // operation's own transaction, before the handler. A throw blocks the
  // operation and rolls back — fail closed.
  //
  // Keyed on operations, never on engine transitions: the kernel sees
  // operations, and must not learn engine internals (star topology). Policy
  // that is CONDITIONAL on vertical data (e.g. "only montage orders need an
  // self-inspection") stays vertical-composed glue inside the operation, as it
  // did in the former Callout demo. Guards live here so that adding or DROPPING a compliance gate
  // lands in the reviewable manifest diff.
  //
  // Optional: every pre-milestone-C manifest still parses unchanged (D-28,
  // additive-only surface).
  guards: z.array(manifestGuard).optional(),
  // RECURRING WORK (#383). A vertical declares operations the platform invokes on
  // every live scope of it, on a cadence, under a system actor — the seam a domain
  // rule triggered by the passage of time (a contract that activates on its
  // start_date) had no way to reach. One phase of `runPlatformSweep`; see scheduleSpec.
  //
  // Optional: additive-only surface (D-28) — every pre-#383 manifest still parses.
  schedules: z.array(scheduleSpec).optional(),
  // PEERS (#1706): other verticals of the same tenant that may call this one's
  // operations through the platform — each with the operations it may invoke (the
  // door's allowlist, possibly empty for a receive-only peer) and the keys it holds
  // while doing so. The keys are seated at provisioning as `vertical:<slug>` grants,
  // the way `schedules` seat `system:<module>` ones, and PERMISSIONS.md renders them,
  // so what another app may do here is part of the reviewed permission diff. See
  // `peerSpec`.
  //
  // Optional: additive-only surface (D-28) — every earlier manifest still parses.
  peers: z.array(peerSpec).optional(),
  // OFFERS (app-contracts §6, build step 5): the contracts this module offers, each with the
  // operations serving it and the keys they check. A caller is admitted to them by a tenant's
  // binding of its install to this one, not by being named here, so the door's allowlist for it is
  // the offer, and PERMISSIONS.md renders the keys an offer opens. See `offerSpec`.
  //
  // Optional: additive-only surface (D-28) — every earlier manifest still parses.
  offers: z.array(offerSpec).optional(),
  // USES (D-89 Q3): the contracts this module's app uses, each with whom a call through it is made as
  // and whether a person's data reaches the app through it, derived from the model by `usesDeclaredBy`.
  // PERMISSIONS.md renders every one, so acting as the person, or receiving personal data, is part of
  // the reviewed permission diff. See `useSpec`.
  //
  // Optional: additive-only surface (D-28) — every earlier manifest still parses.
  uses: z.array(useSpec).optional(),
  // DELEGATIONS (#3161): other apps of the same tenant that may act for a PERSON here — a master
  // calling its plugin as the signed-in person, with that person's token exchanged at the issuer
  // — each with the keys of this vertical it may act with. Where `peers` seats keys for the app
  // itself, this grants nothing: the keys are a per-request ceiling over the person's own roles.
  // PERMISSIONS.md renders it, so letting another app act for people here is part of the reviewed
  // permission diff. See `manifestDelegation`.
  //
  // Optional: additive-only surface (D-28) — every earlier manifest still parses.
  delegations: z.array(manifestDelegation).optional(),
  // CONNECTION LANDINGS (#2316): which operation a poll-only connector's data lands through,
  // per provider, and the key the connection holds while it does. Lifted into the permission
  // registry, so PERMISSIONS.md renders it and the permission digest moves with it: the key a
  // connection is given is part of the reviewed permission diff, as a peer's is. The platform
  // grants it and binds each live connection of the provider from the RUNNING version's
  // declaration. See `connectionLandingSpec`.
  //
  // Optional: additive-only surface (D-28) — every earlier manifest still parses.
  connections: z
    .array(connectionLandingSpec)
    .superRefine((ls, ctx) => {
      const seen = new Map<string, (typeof ls)[number]>();
      for (const landing of ls) {
        const prior = seen.get(landing.provider);
        if (prior) {
          const mixedFortnox = landing.provider === 'fortnox' &&
            (prior.options?.kind ?? 'ledger') !== (landing.options?.kind ?? 'ledger');
          ctx.addIssue({ code: 'custom', message: mixedFortnox
            ? 'one Fortnox landing kind per scope; use a separate scope for the other kind'
            : 'a module declares at most one landing per provider — a connection binds one operation per scope' });
        } else seen.set(landing.provider, landing);
      }
    })
    .optional(),
  // FRESHNESS EXPECTATIONS (#1232): event types this module expects to keep
  // arriving, and how stale is too stale. See freshnessSpec; evaluated scope-side
  // by the sweep, no permission needed — it is a read of the scope's own outbox.
  //
  // Optional: additive-only surface (D-28) — every earlier manifest still parses.
  freshness: z.array(freshnessSpec).optional(),
  // OPERATION WITHDRAWAL (K-17, the complement that makes guards enforceable).
  // Operation names whose DEFAULT BINDING this module suppresses in the host it
  // registers into: the name stops resolving — an invoke fails 'unknown
  // operation', exactly as if it had never been registered. Order-independent
  // (withdraw before or after the owning module registers) and opt-in.
  //
  // Withdrawal removes the BINDING, not the capability: the engine's in-scope
  // function (e.g. `closeWorkOrder`) stays composable, which is how a vertical
  // re-offers the same transition behind its own guarded operation. A module may
  // not withdraw its own operations.
  //
  // Optional: additive-only surface (D-28).
  withdraws: z.array(z.string().min(1)).optional(),
  entitlementKey: z.string().regex(/^[a-z0-9-]+$/), // the SKU flag that gates loading (D-20)
  // DECLARED ENVIRONMENT. Optional, additive-only (D-28): the config a deployment
  // must provide, self-describing so a host/console can render a settings form and
  // validate required keys. Coherent for a STANDALONE-deployed app (its own worker
  // script owns its own secrets); a hosted dispatch vertical (one script serving many
  // tenants' scopes) delivers per-tenant config through the connection store instead,
  // never per-app worker secrets.
  envSpec: z.array(envVarSpec).optional(),
  // MARKETPLACE / registry-driven install (marketplace-publish.md). All additive (D-28),
  // carried on push so the dashboard installs a vertical without a hardcoded catalog entry.
  //
  // `ownerGrants` — the permissions a fresh install's OWNER is granted on day one. The role
  // TABLE stays vertical-owned + runtime-customizable (three-layer rule); only this day-one
  // grant is declared. Scope-provisioning verticals only; a pure capability provider omits it.
  ownerGrants: z.array(permissionKey).optional(),
  // The full entitlement set an install grants (the vertical's own + any it composes). Absent
  // ⇒ derive from `entitlementKey`.
  entitlements: z.array(z.string().regex(/^[a-z0-9-]+$/)).optional(),
  // Capabilities this vertical PROVIDES (auth-server → `oidc-issuer`) and REQUIRES (an app that
  // delegates auth → `oidc-issuer`). A consumer binds a provider tenant-side via the connection
  // store (§4) — no `kind` flag, no bundling.
  provides: z.array(capability).optional(),
  requires: z.array(capability).optional(),
  api: z.string().optional(), // path to emitted OAS for the HTTP surface, if any (D-22)
  // #827: what the kernel derives a per-scope FTS5 index from. `table`/`idColumn`
  // are not authored — `manifestEntities()` fills them in from the entity registry,
  // which is also what checks `fields`. Optional here because a hand-written
  // manifest may predate the registry; the kernel refuses to provision an index
  // without them rather than guessing at a table name.
  searchables: z
    .array(
      z.object({
        entityType: declaredEntityType,
        fields: z.array(z.string().min(1)).min(1),
        table: z.string().min(1).optional(),
        idColumn: z.string().min(1).optional(),
        tokenizer: z.enum(['prefix', 'substring']).optional(),
      }),
    )
    .optional(),
  // #811: what the kernel derives a per-scope list index from, and validates a
  // `?sort=`/filter against. Same authoring rule as `searchables` — `table` and
  // `idColumn` come from the entity registry via `manifestLists()`, never by hand
  // — and the same refusal: the kernel will not provision an index it has to
  // guess a table name for.
  //
  // Derived from the operations, not written beside them: `listsDeclaredBy()`
  // reads every `paged.over` the way `eventsEmittedBy()` reads every `emits`, so
  // a paged read and its index cannot describe different columns.
  lists: z
    .array(
      z.object({
        entityType: declaredEntityType,
        sortable: z.array(z.string().min(1)).min(1),
        filterable: z.array(z.string().min(1)).optional(),
        table: z.string().min(1).optional(),
        idColumn: z.string().min(1).optional(),
      }),
    )
    .optional(),
  // #119: the entities that can be archived and/or trashed, each with its own permission key.
  // The kernel derives two columns on the entity's table from this, hides archived and trashed
  // rows from `ctx.page`/`ctx.search` by default, and gates `ctx.archive`/`ctx.trash` on the
  // declared key. Same authoring rule as `searchables`: `table`/`idColumn` come from the entity
  // registry via `manifestEntities()`. Optional + additive (D-28).
  entityStates: z.array(entityStateDeclaration.extend({ entityType: declaredEntityType })).optional(),
  // #2068: how a subject erasure reaches this module's own tables, derived from each entity's
  // `erasable` + `erasure` by `manifestEntities()`. The kernel blanks or deletes the declared
  // rows inside `shredSubject`, runs the module's `onSubjectErased` hook within `tables`, and
  // names every `unreached` entity on the receipt. Optional + additive (D-28).
  erasure: subjectErasureDeclaration.optional(),
  // #2166: the entities that declare `updatedAt`/`updatedBy`, derived from each entity's
  // `stamps` by `manifestEntities()`. The host holds those columns true on every row an operation
  // or a consumer emits about. Absent when nothing declares the pair. Optional + additive (D-28).
  updatedStamps: z.array(updatedStampDeclaration.safeExtend({ entityType: declaredEntityType })).optional(),
  // UI contributions, composed into the vertical's app at BUILD time by the
  // shell (design doc §7.4, K-15). Component values are module-relative import
  // paths. All contributions are permission-keyed; the shell renders them
  // permission-aware from the proof-path checker.
  ui: z
    .object({
      routes: z
        .array(z.object({ path: z.string().min(1), screen: z.string().min(1), permission: permissionKey }))
        .optional(),
      nav: z
        .array(
          z.object({
            label: z.string().min(1), // i18n key
            icon: z.string().optional(),
            to: z.string().min(1),
            permission: permissionKey,
          }),
        )
        .optional(),
      // the EntityRef → view registry: cross-engine rendering without imports
      entityViews: z
        .array(z.object({ entityType: declaredEntityType, view: z.string().min(1) }))
        .optional(),
      widgets: z
        .array(z.object({ slot: z.string().min(1), component: z.string().min(1), permission: permissionKey }))
        .optional(),
      settingsPanels: z
        .array(z.object({ label: z.string().min(1), component: z.string().min(1), permission: permissionKey }))
        .optional(),
    })
    .optional(),
}).superRefine((m, ctx) => {
  // #1705: one declaration per (source, type) and one export per type. A second entry would
  // be read by whichever consumer of the list came first, so the two could disagree about
  // the schemaVersion delivered, or about the key that releases it. Refused at parse,
  // where the error is readable. A new field, so only a new declaration can fail (D-28).
  const consumed = new Set<string>();
  for (const [i, c] of m.events.consumes.entries()) {
    const key = `${c.from ?? ''}\u0000${c.type}`;
    if (consumed.has(key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['events', 'consumes', i],
        message: c.from
          ? `module '${m.id}' consumes '${c.type}' from '${c.from}' twice — one entry per source and type`
          : `module '${m.id}' consumes '${c.type}' twice — one entry per type`,
      });
    }
    consumed.add(key);
    // K-74: a receiver's policy governs a broker's deliveries, and only an import has one.
    if (c.delivery !== undefined && c.from === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['events', 'consumes', i, 'delivery'],
        message:
          `module '${m.id}' declares a delivery policy for '${c.type}', which it consumes in its own scope — ` +
          'only a subscription to another app (`from`) is delivered by a broker',
      });
    }
  }
  // D-89: one entry per (contract, member), the contract spelled canonically, as an offer's is.
  const usedEvents = new Set<string>();
  for (const [i, u] of (m.events.uses ?? []).entries()) {
    if (parseContractName(u.use)?.canonical !== u.use) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['events', 'uses', i, 'use'],
        message: `module '${m.id}' takes events through '${u.use}', which is not a contract name in its canonical @<owner>/<name>@<major> spelling`,
      });
    }
    const key = `${u.use}\u0000${u.event}`;
    if (usedEvents.has(key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['events', 'uses', i],
        message: `module '${m.id}' takes '${u.event}' through ${u.use} twice — one entry per contract and member`,
      });
    }
    usedEvents.add(key);
  }
  const exported = new Set<string>();
  for (const [i, e] of (m.events.exports ?? []).entries()) {
    if (exported.has(e.type)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['events', 'exports', i],
        message: `module '${m.id}' exports '${e.type}' twice — one export, one key, one version per type`,
      });
    }
    exported.add(e.type);
  }
  // #1706: one entry per peer vertical per module. Two entries for one slug would be
  // read as their union at the door, and a reviewer reading the second would not see
  // the first — so the declaration has to say it once.
  const peers = new Set<string>();
  for (const [i, p] of (m.peers ?? []).entries()) {
    if (peers.has(p.vertical)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['peers', i, 'vertical'],
        message: `module '${m.id}' declares peer '${p.vertical}' more than once — declare it once`,
      });
    }
    peers.add(p.vertical);
  }
  // Step 5: one entry per contract, spelled canonically, for the reason `peers` has one per vertical.
  const offered = new Set<string>();
  for (const [i, o] of (m.offers ?? []).entries()) {
    const name = parseContractName(o.contract);
    if (name?.canonical !== o.contract) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['offers', i, 'contract'],
        message: `module '${m.id}' offers '${o.contract}', which is not a contract name in its canonical @<owner>/<name>@<major> spelling`,
      });
    }
    if (offered.has(o.contract)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['offers', i, 'contract'],
        message: `module '${m.id}' offers ${o.contract} more than once — declare it once`,
      });
    }
    offered.add(o.contract);
    // K-75 Q3: out of order, a loss and a late event look the same to a copy.
    const unkeyed = (o.copied ?? []).filter((type) => !m.events.emits.some((e) => e.type === type && e.delivery?.key === 'entity'));
    if (unkeyed.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['offers', i, 'copied'],
        message:
          `module '${m.id}' offers ${o.contract}, whose copies follow ${unkeyed.join(', ')} — declare ` +
          "`delivery: { key: 'entity' }` on each in `events.emits` (`deliveryDeclaredBy`), so one entity's events are sent in order",
      });
    }
  }
  // D-89 Q3: one entry per contract, spelled canonically, as an offer's.
  const used = new Set<string>();
  for (const [i, u] of (m.uses ?? []).entries()) {
    if (parseContractName(u.contract)?.canonical !== u.contract) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['uses', i, 'contract'],
        message: `module '${m.id}' uses '${u.contract}', which is not a contract name in its canonical @<owner>/<name>@<major> spelling`,
      });
    }
    if (used.has(u.contract)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['uses', i, 'contract'], message: `module '${m.id}' uses ${u.contract} more than once — declare it once` });
    }
    used.add(u.contract);
  }
  // #3161: one entry per actor, for the reason `peers` has one per vertical: two would be read
  // as their union, and a reviewer reading the second would not see the first.
  // D-89 (row 14): so is one per contract, and a module delegates only through a contract it offers.
  const actors = new Set<string>();
  const offers = new Set((m.offers ?? []).map((o) => o.contract));
  for (const [i, d] of (m.delegations ?? []).entries()) {
    const named = d.actor ?? d.contract ?? '';
    if (actors.has(named)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['delegations', i, d.actor !== undefined ? 'actor' : 'contract'],
        message: `module '${m.id}' declares a delegation to '${named}' more than once — declare it once`,
      });
    }
    actors.add(named);
    if (d.contract !== undefined && !offers.has(d.contract)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['delegations', i, 'contract'],
        message: `module '${m.id}' delegates through ${d.contract}, which it does not offer — only an install bound for a contract this module offers can be delegated to by it`,
      });
    }
  }
  // #1232: a freshness expectation naming a type this module neither emits nor
  // consumes would read as permanently stale forever — a typo becoming a permanent
  // red pill. Refused at parse (push/registration), where the error is readable.
  // Additive under D-28: only a NEW declaration can fail this. A vertical watching
  // an engine's events lists the type in `consumes`, which star topology already
  // requires of it.
  if (!m.freshness?.length) return;
  // Only IN-SCOPE consumes count (#1705). Freshness is judged against this scope's own
  // outbox, and an imported event never lands there — it is delivered, not re-emitted —
  // so an expectation on one would be exactly the permanent red this check exists to stop.
  const known = new Set(
    [...m.events.emits, ...m.events.consumes.filter((c) => c.from === undefined)].map((e) => e.type),
  );
  for (const [i, f] of m.freshness.entries()) {
    if (!known.has(f.eventType)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['freshness', i, 'eventType'],
        message:
          `freshness names '${f.eventType}', which module '${m.id}' neither emits nor consumes — ` +
          `an expectation on a type that can never arrive would read as permanently stale`,
      });
    }
  }
});
export type ModuleManifest = z.infer<typeof moduleManifest>;

/**
 * Where a vertical's scope lifecycle is held (#1713), declared in package.json
 * `substrat.lifecycle`. ABSENT is every vertical built on `@substrat-run/vertical-host`: the
 * platform delivers each scope's lifecycle to `/internal/lifecycle`, and the deployment holds
 * its own timers, retries and background work by it.
 *
 * `'router'` says the router's refusal of a held scope's requests (#1730) is the whole hold:
 * the deployment does no work a request did not start, so there is nothing for a delivered
 * lifecycle to hold, and the platform delivers none (nor asks it for a tenant record, #2016).
 * For a deployment that serves its own `/internal/*` surface rather than vertical-host's —
 * the auth-server is the one today — and which therefore has no route to deliver to.
 *
 * Declared, not granted: it exempts the deployment from nothing it could not already ignore,
 * since the hold a delivery puts in place is enforced by the vertical's own bundle. A
 * vertical-host vertical that declares it loses the hold on its timers, which is why it is a
 * value naming where the hold is, not a switch.
 */
export const lifecycleHold = z.enum(['router']);
export type LifecycleHold = z.infer<typeof lifecycleHold>;
