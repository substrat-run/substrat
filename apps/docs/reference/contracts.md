# @substrat-run/contracts

The **source of truth** for every data shape that crosses a Substrat boundary. Schemas
are written in [Zod](https://zod.dev), so the reviewed artifact *is* the runtime
validator — OpenAPI and JSON Schema documents are emitted from this package, never
hand-maintained beside it.

```sh
pnpm add @substrat-run/contracts zod
```

## IDs (`ids.ts`)

Branded ULID types — opaque, sortable, no PII, and unmixable at compile time:

| Schema | Type | Notes |
|---|---|---|
| `tenantId` | `TenantId` | |
| `scopeId` | `ScopeId` | a `ScopeId` won't typecheck as a `TenantId` |
| `principalId` | `PrincipalId` | a tenant subject |
| `platformActorId` | `PlatformActorId` | a control-plane staff subject — branded apart from `PrincipalId` so the two can't be confused |
| `eventId` | `EventId` | |
| `dataSubjectId` | `DataSubjectId` | keys crypto-shredding erasure |
| `moduleId` | `ModuleId` | npm-package-shaped: `@substrat-run/engine-workorder` |
| `instant` | `Instant` | ISO 8601 with timezone, normalised to UTC; stamped kernel-side |
| `calendarDate` | — | `YYYY-MM-DD`, a real month/day check, no time and no zone — a day, never an implicit midnight; never compared with or coerced into an `instant` |
| `permissionKey` | `PermissionKey` | module-namespaced: `workorder:create` |
| `slug` | — | URL-safe identifier |

```ts
import { tenantId, type TenantId } from '@substrat-run/contracts';

const t: TenantId = tenantId.parse(input); // validated + branded
```

IDs are deliberately meaning-free: they appear in logs and billing systems outside any
jurisdiction, so they must never encode anything.

## Tenancy (`tenancy.ts`)

`tenant` / `Tenant`, `scope` / `Scope`, plus `tenantStatus`, `scopeStatus`,
`storageShape` (`'A' | 'B'`) and `jurisdiction` (`'eu' | 'us' | 'global'`, plus
`provisionableJurisdiction` — the subset the control plane currently accepts), and `createTenantInput`.
Also `org` / `Org` and `createOrgInput` — organizations inside a tenant, which
membership tuples point at and `grantToOrg` targets. `migrationFailure` on a scope is
non-null when its last migration attempt failed on a host that runs its modules; a
hosted app's scope keeps it null, so null is not a sign of health there.
`scopeLifecycle` is what a scope is told of its tenant's state through the tenant's revision:
`pausedUntil` while it is paused, and `heldUntil` while its team is held at the serving ceiling
(D-88). The control plane sets them only while its pause and serving-ceiling switches
(`BILLING_ALLOWANCE_PAUSE`, `BILLING_SERVING_CEILING`) are on, which today is the test environment
only. A held scope's background work waits (schedules, the due alarm, the sweeper's pass,
retries, jobs) and no write is refused. See [Tenants & scopes](/concepts/tenancy).

## Control plane (`control-plane.ts`)

`adminAction` (the enum of audited control-plane mutations) and `adminLogEntry` /
`AdminLogEntry` — one append-only audit row: actor, action, target, before/after,
timestamp. `tenantId` is nullable for platform-level actions that target no tenant;
`causedBy` holds the id of the event that caused the action, when one did, which is what
joins the two halves of the [connector seam](/concepts/events#the-connector-seam).

Identity lives here too: `identityLink`, `resolvedIdentity`, `identityPool` /
`poolTopology` (`'central' | 'tenant-bound'` — whether the same external subject id in
two tenants is one human or two), and `orgMembership`, whose `revokedAt` is a tombstone
rather than a deletion. See [The platform layer](/concepts/platform) and
[Authentication & identity](/concepts/identity).

The owner seat of a hosted scope (#925) is here as well: `ownerSeat` / `OwnerSeat` —
`claimed` | `unclaimed` | `unknown`, the bound `owner`, whether the plain first-sign-in
path is still `open` and until when, and whether a `claimLink` is outstanding — and
`ownerClaimLink` / `OwnerClaimLink`, the freshly minted `claimUrl` + `expiresAt` that
rides one exchange from the app through the control plane to the dashboard and is
persisted by nobody (the app keeps only its hash).

The control plane's operator reads and acts have their shapes here too: `deliveryRedriveInput` /
`deliveryRedriveAudit` (a dead-lettered delivery sent again, and its audit row), `ACCESS_LOG_METHODS`
(every read the access log records), `connectionBindingHealth` / `connectionBindingIssue` and the
connection checkout (`connectionCheckoutRequest` / `connectionCheckoutResult`: a line's `unitAmount` is at most
32 characters, and the return URLs at most 5000, the length the payment provider holds them to), the cost rollups
(`costDay`, `costAttribution`, `costRollupReading`, the Cloudflare usage and container readings,
`OBSERVABILITY_RETENTION_DAYS`), and `staleScopesReading` (scopes left behind, by `staleScopeFindingKind`).

## Errors (`errors.ts`)

The failure vocabulary, one closed taxonomy for every layer (D-22 / RFC 9457):

- `errorCode` / `ErrorCode` — `unauthenticated`, `permission_denied`, `forbidden`,
  `not_found`, `conflict`, `validation_failed`, `precondition_failed`, `rate_limited`,
  `unavailable`, `internal`. A module never invents a code; it narrows one with a
  `reason` slug it owns (`conflict` + `reason: 'already_exported'`).
- `problem` / `Problem` — the wire body: the RFC 9457 members plus `code` and the
  per-code extensions in `PROBLEM_EXTENSIONS` (`permission_denied.permission` /
  `.entity`, `validation_failed.errors` as `validationIssue[]` — path, message, code —
  `precondition_failed.entity`, `rate_limited.retryAfter` and its optional `reason`). `PROBLEM_CONTENT_TYPE`,
  `PROBLEM_TYPE_BASE` and `problemTypeFor(code)` name the `type` URIs; `PROBLEM_CATALOG`
  and `DOCUMENTED_ERROR_CODES` are what the OpenAPI emitter documents.
- `substratError(code, message, extensions?)` — the one way to throw: it types *and*
  parses the extensions at the throw site. `SubstratError`, `isSubstratError`,
  `errorCodeOf`.
- `toProblem(err, instance?)` — any thrown value to a `Problem`, an unknown one becoming
  `internal` with nothing leaked; `problemForStatus` for the transport-level cases.
  `validationIssuesFrom(zodError)` is what turns a failed input parse into the
  `validation_failed.errors` member.
- `wireFailure` / `toWireFailure` / `fromWireFailure` — the same error carried across a
  structured-clone or RPC boundary and rehydrated as the same class on the other side.

See [Failures are data](/concepts/api-design#_5-failures-are-data).

## Published module seam (`seam.ts`)

"Parse, don't trust" in the other direction (#771): a value crossing a published module's published
surface is parsed on the way **out**, not merely typed. The failure that catches is an
app compiled against 0.3 of a published module and running against 0.4, whose row shape moved — the
app reads a field that is now `null` and the first symptom is wrong data on a screen
rather than a throw.

`engineSeam(name)` binds both halves to the name one published module answers under, in one line
(#970 — four published modules previously carried byte-identical copies that differed only in that
name):

```ts
const { returns, columnsOf } = engineSeam('engine-workorder');
```

- `returns(schema, surface, value)` — parses a value against the schema the published module
  publishes, or refuses to publish it. Parse **always**, including bulk reads: dev-only
  validation is absent exactly where the version skew lives. Every read behind the helper
  is one row or one page, so the parsed set is bounded by construction.
- `columnsOf(schema)` — the `SELECT` list *derived* from that schema, so a read asks for
  exactly the columns the seam promises. `SELECT *` pinned the published shape to whatever
  the physical table happened to hold.

A mismatch throws **`internal`**, deliberately, not `validation_failed`: the caller's input
was already parsed and is not what went wrong, a 400 would blame the caller for a fault on
the published module's side, and `toProblem` drops `internal`'s detail from the body — so the drift is
logged rather than handed to a client that can do nothing with it.

## Pagination (`pagination.ts`)

The one list convention: keyset pages over the list's own sort key, `{ entries,
nextCursor }` out. `ListPage` (`limit`, `cursor`, `order` — the kernel-side params,
unset limit meaning *unbounded* for an internal caller), `listPageQuery` /
`ListPageQuery` (the HTTP query, which always defaults a page), `Page<T>` and
`CountedPage<T>` (`total`, opt-in per operation because it is a second query),
`PositionedPage<T>` (`position`, opt-in: where the event stream stood at the first page, and `rowSequences`, each row's newest number in its entity's stream, K-75),
`pageOf` / `countedPageOf` / `mapPage` / `isPage` / `pageSchema`, `listLimitOf`
(`LIST_PAGE_DEFAULT` 20, `LIST_PAGE_MAX` 200 — one resolution for the HTTP layer,
`ctx.page` and handler-composed reads), the `Link` and `X-Total-Count` headers
(`PAGE_LINK_HEADER`, `PAGE_TOTAL_HEADER`, `PAGE_EXPOSED_HEADERS`, `nextPageLink`),
`LIST_SORT_PARAM`, `pageVisible` — the walk a per-row-filtered read owns, bounded by
`VISIBLE_SCAN_BUDGET` and read in `VISIBLE_BATCH`-row batches; writable scope operations
return a sealed continuation at a budget stop, including on an empty page, while read-only
and copy walks return no budget-stop cursor (#2074); `Page.rowCursors`,
each row's own cursor, which `pageOf`, `mapPage` and `ctx.page` return
when asked (`rowCursors: true`) and `withoutRowCursors` strips at the wire — and
`pageOverFold`, which cuts a page off a list the handler **already folded in memory** (the
`paged: { sortKey }` half of #811, as a function).

The cursor key `pageOf` / `pageOverFold` reads must be **unique** and ordered the same way
the query is, or the walk skips or repeats the tie. `CURSOR_FIELD_SEPARATOR` is what joins
the halves of a composite cursor when the ordering column is not unique — `U+0000`, chosen
because it cannot occur in an ISO instant, a ULID or a key. Name it rather than spelling the
byte inline, so the two ends of one cursor cannot drift apart:

```ts
pageOverFold(entries, input, (e) => `${e.occurredAt}${CURSOR_FIELD_SEPARATOR}${e.id}`);
```

See [Lists are pages, not dumps](/concepts/api-design#_4-lists-are-pages-not-dumps) and
[You compose it — `sortKey`](/concepts/model#compose-sortkey).

## Concurrency (`concurrency.ts`)

The wire half of optimistic concurrency (#129): `ETAG_HEADER` (`ETag`, always strong),
`IF_MATCH_HEADER`, `CONCURRENCY_EXPOSED_HEADERS`, `etagOf(version)` and
`ifMatchAdmits(ifMatch, version)`. The version itself is the ULID of the entity's last
event and lives in the kernel (`entityVersionOf`), because contracts sits below the
spine and must not know which table answers. A stale tag is a `precondition_failed`
`Problem` that deliberately does not carry the current version. See
[A read-modify-write says what it is writing over](/concepts/api-design#_7b-a-read-modify-write-says-what-it-is-writing-over).

## Idempotency (`idempotency.ts`)

The wire half of request idempotency (#116): `IDEMPOTENCY_KEY_HEADER`
(`Idempotency-Key`), `IDEMPOTENCY_REPLAYED_HEADER`, `IDEMPOTENCY_EXPOSED_HEADERS`,
`isValidIdempotencyKey` (`IDEMPOTENCY_KEY_MAX_LENGTH`), `canonicalJson` and
`requestFingerprint(operation, input)` — what makes two requests *the same request*, so a
second key use with a different fingerprint is a reuse (`IDEMPOTENCY_REUSED`, 409) rather
than a replay — plus `IDEMPOTENCY_RETENTION_MS` (24 h), `IDEMPOTENCY_RESULT_LIMIT` and
`IDEMPOTENCY_REPLAY_UNAVAILABLE`. The table that remembers the answer is the kernel's
(`_substrat_idempotency`). See [Writes are safe to retry](/concepts/api-design#_7-writes-are-safe-to-retry).

## Impersonation (`impersonation.ts`)

Acting as a principal with the real actor preserved (K-42): `beginImpersonationInput`
(tenant, scope, `principal`, a `reason` of at least `IMPERSONATION_MIN_REASON` characters,
`mode`, `minutes`), `impersonationMode` (`'read-only' | 'write'`), `impersonationSession`
/ `ImpersonationSession` and its `impersonationSessionId`, `impersonationStamp` (the
`{ session, actor }` pair every outbox row, denial and platform intent written under a
session carries), `impersonationFilter`, and the bounds — `IMPERSONATION_MAX_MINUTES`
(60, an over-ask is refused rather than clamped), `IMPERSONATION_DEFAULT_MINUTES` (15),
`DEFAULT_IMPERSONATION_LIMIT`.

## Denials (`denial.ts`)

The refused-check log's shapes (K-35): `permissionDenial` / `PermissionDenial`,
`denialFilter` (actor, permission, operation, `since`/`until`), `denialBucket` and
`denialSummary` (per actor and key, busiest first, with the window's own floor), and
`DEFAULT_DENIAL_LIMIT` / `DENIAL_LIMIT_MAX`. A denial made while another app acted for a person
carries that app's `delegation` stamp (#3161), as an event does. Read through `HostAdmin.listDenials` /
`summarizeDenials`. See [Denials are recorded](/concepts/permissions#denials-are-recorded).

## Refusals (`refusal.ts`)

The refusal log's read shapes (#1745), the denial log's sibling: `refusalRecord` /
`RefusalRecord` (its `kind`, `transition` or `guard`; the record, `fromState`, `attemptedState`,
`operation`, the `guard` predicate on a guard row, the actor and its `actorKind`, the problem
code as `reason`, the `invocationId`), `refusalFilter` (kind, record, actor, operation, call,
`since`/`until`), and `DEFAULT_REFUSAL_LIMIT` / `REFUSAL_LIMIT_MAX`. `fromState` is null on a
guard row, and `undeclared` (`UNDECLARED_STATE`, from `lifecycle.ts`) when the record was in no
declared state. A reason outside `problemReason` (in `errors.ts`, the grammar every problem code is
written in) is kept as `unrecognized` (`UNRECOGNIZED_REFUSAL_REASON`). A record type that is not spelled as
an entity type is kept as `undeclared` (`refusalEntityType`, `UNDECLARED_ENTITY_TYPE`). `nameRefusedRecord(err, ref)` / `refusedRecordOf(err)` let a guard predicate name the
record its refusal is about. Read through `HostAdmin.listRefusals`. See
[A refusal is recorded](/concepts/lifecycle).

## Events (`events.ts`)

- `entityRef` / `EntityRef` — the opaque `(entityType, entityId)` reference everything
  generic binds to.
- `piiClass` — `'none' | 'pseudonymous' | 'direct'`, required on every event.
- `domainEventInput` — what module code passes to `emit()`; origin fields deliberately
  absent.
- `domainEvent` — the full kernel-stamped envelope.
- `actor` — who acted: a `PrincipalId`, `{ system: ModuleId }` (a schedule),
  `{ connection }` (a connector's callback), `{ capability }` (whoever held a shared
  secret) or `{ vertical, scope }` (another app of the same tenant). On a call an app
  made *for* a person, `actor` stays the person and the envelope's `delegation` stamp names
  the app; a history entry and a denial carry the same stamp.

A stored event also carries `entitySeq` (K-75): its place in its entity's own stream, the count of
every event about that entity so far. An `exportedEvent`, what another app receives, carries it as
`sequence.number`, with `sequence.previous`: the number of the last event before it that app was due
([keeping a copy](/concepts/cross-vertical#keeping-a-copy-of-an-entity)). Both are absent on an event
written before the count existed.

The schema enforces the crypto-shredding invariant: a PII-classed event without a
`subjectId` fails validation. See [Events & audit](/concepts/events).

## Permissions (`permission.ts`)

The authored surface: `node`, `roleDefinition`, `roleAssignment`, `capabilityGrant`.
The evaluation representation: `objectRef`, `relationTuple` (internal to checkers).
The results: `decision` / `Decision` (proof-carrying discriminated union) and
`effectivePermissions`. `connectionGrant` is one key held by a connection, on a scope or tenant,
or on one `entity` of the scope (#4857); `entityOfGrantObject` reads the entity back from a stored
grant's object, `undefined` for a whole scope or tenant. See [Permissions](/concepts/permissions).

## Module manifest (`manifest.ts`)

`moduleManifest` / `ModuleManifest` — the self-description every module ships:
permissions, events (emits/consumes), migrations + skew window, attachment targets,
entity relations, entitlement key, searchables (`{ entityType, fields, tokenizer? }` — the
table and id column are filled in by `manifestEntities` from the entity registry, and the
kernel derives a per-scope FTS5 index from the result), UI contributions, `envSpec`
(`envVarSpec[]` — the declared environment that the Dashboard's Env form renders from; a non-secret setting may opt in to `previewCarry`, re-delivered to a preview on every push, and a secret or `kind: 'model'` setting may not),
`schedules` (`scheduleSpec[]` — recurring work: `{ operation, cadence: { everyMinutes },
input?, permissions }` the platform sweep runs on every live scope under a system actor),
`peers` (other apps that may call this one, and the keys each holds), `delegations`
(apps that may act for a person here, and the keys each is capped to), `offers` (`offerSpec[]` —
the [contracts](#app-contracts-app-contracts-ts) this module serves, each with its operations and
the keys they check; a caller is admitted by a tenant's binding, so an offer names none),
and `freshness` (`freshnessSpec[]` — freshness expectations: `{ eventType, within: { hours } }`,
hours by design; the `eventType` must be in the module's own `events.emits ∪ consumes`, or
`moduleManifest.parse` refuses it, since an expectation on a type that can never arrive would
read as permanently stale). Each `events.emits` entry may carry the sender's `delivery`
(`senderDelivery`, K-74): `key` (`'entity'`, the event's own entity, or `{ field }`, a top-level
payload field) names the ordering lane a receiver that asks for order is held to, `ttl: { minutes }`
is how long the message is worth delivering after its commit (past it, a delivery goes to dead letter
and is not resent), and `repeatSafe: false` says a second delivery is not harmless outside the
platform. The broker sends such a message to dead letter when it cannot tell whether the
receiver applied it. The next send then requires an explicit resend. A `429` confirms the receiver
declined the attempt, so the broker can still send after the requested wait. Each app's
`asyncapi.json` states the policy, re-emitted by `pnpm lint:asyncapi --check`,
with each message's payload as JSON Schema: `eventPayloadSchemasOf(operations)` converts every
operation's `emits` payload the way `exportedEventSchemasOf` converts an exported one for
`model.json`. An event a module emits from code rather than through an operation's `emits` states
its payload in `ModuleRegistration.emittedPayloads` (a Zod schema per type and version, converted by
`eventPayloadJsonSchemaOf`, the same conversion), and a message neither states says so in
`x-substrat-payload`.
An `events.consumes` entry with `from` may carry the receiver's `delivery` (`receiverDelivery`,
K-74): `attempts` (1 to 50), `backoff: { initialMs, multiplier, maxMs }` (waits from 1 s to a day),
`jitter` (0 to 1) and `ordered`. Whatever it leaves out is the platform's default. A first wait
longer than `maxMs` is refused. If `maxMs` is left out, the limit is the platform's 10 minutes.
`moduleManifest.parse` refuses it on an in-scope consume, which no broker delivers. A host refuses
two modules importing one (source, type) under different resolved policies. `asyncapi.json` states
each relayed receive with the policy resolved and `declared` true or false. `substrat push` carries
the declared policies in the manifest's `importDelivery` (one row per import that declares one, read
back by `importDeliveryOfManifestJson`). That field is outside the permission registry, so a change of
retries moves no permission digest. The receiving app's broker applies it: a relayed event is
delivered to the scope under that import's attempts, backoff, ordering, pause and dead letter, and
an import that declares none runs under the platform's. The broker delivers only for a tenant the
platform has switched it on for; it is off by default, and until then a relayed import is carried
the way it was before the broker.
Field-by-field walkthrough in [Modules & the manifest](/concepts/modules).

The platform's names for what an upload supplies beside the sweeper live here
(`PLATFORM_BROKER_CLASS`, `PLATFORM_BROKER_BINDING`, `PLATFORM_DELIVERY_BROKER_KEY`, K-74), and `signInSetupOf` judges one install's sign-in setup the way
the running app selects its provider.

`checkSubject` — who a permission check is *about*: `{ kind: 'principal' | 'connection'
| 'system' | 'capability', id }`, or `{ kind: 'vertical', id, scope }`. `systemGrant` grants a permission to a module's system principal
(`{ moduleId, permission, node, … }`), the scheduler analogue of `connectionGrant`.

## Peer calls (`peer.ts`, `peer-transport.ts`)

One app of a tenant calling another. `peerSpec` is the receiving app's side, a `peers` entry: the
caller, at most `PEER_OPERATIONS_MAX` operations and `PEER_PERMISSIONS_MAX` keys. `verticalCaller`
is the caller as the platform states it. `peerCallRequest` / `peerCallResponse` are the call: it
names the target and the operation and never the caller, and a body that names one is refused.
The target is exactly one of `vertical`, an app's slug, or `contract`, a contract in its canonical
spelling (D-89): the call then goes to the install the caller's own install is bound to for that
contract, and `operation` names one of the contract's members. `contractTargetOf` tells the two
apart for every reader.
`peerOnBehalf` carries a person's token, which only the target verifies. `PEER_CALL_DEPTH_MAX` (4)
bounds a chain of synchronous calls. `peerBinding` is the tenant's choice of instance, with the
contracts it was made for, and `peerSwitch` cuts a peer off. See
[App-to-app communication](/concepts/cross-vertical).

## Dependencies, people and delegations

- `appDependencies` (`dependencies.ts`) — package.json `substrat.dependencies`, one entry per other
  app. A push folds each entry into `calls`, and into `people` when the entry says so
  (`foldDependencies`). Both spellings stay valid, at most `PEER_CALLS_MAX` apps in all.
  An entry may also name the contracts it uses with that app, such as `"uses": ["@todo/lists@1"]`.
  Each must be one the app's model uses, and belongs to one entry, or the push is refused
  (`dependencyUseProblems`). It admits nothing: the tenant's binding of the contract does, and that
  binding then goes only to an install of the app the entry names. A push that newly names a bound use
  under another app than the one its install runs is refused, so a use moves to another app on its peers
  panel, never by a push. A mismatch the running version already names holds up no push.
- `people.ts` — the person contract (K-63), `@substrat/identity.person@1`: `personResolveInput` →
  `personResolveOutput` (an id, a status and role keys, never a name or an address) and the optional
  `personProfileInput` → `personProfileOutput`. `peopleDeclaration` names the app asked and how long
  an answer is kept, at most `PEOPLE_TTL_SECONDS` (300).
- `delegations.ts` — `delegationGrant`: the app that may act for a person, the `delegationChannels`
  it may use (`mcp`, `peer`) and its ceiling, which is either a list of keys or `OWN_KEYS` (`'own'`),
  whatever the person holds here. `own` reaches the `mcp` channel only. `delegationStamp` is what an
  event or a denial written during such a call carries beside its actor.

See [Authentication & identity](/concepts/identity).

## Machine clients and the API resource (`machine-client.ts`, `api-resource.ts`) {#machine-clients}

An app declares the issuer scopes its machine client needs at its team's auth-server in
package.json `substrat.issuerScopes` (`issuerScopes`, at most 32, each named once, and never a
scope a person grants by signing in). Declaring is a request: the issuer's operator ceiling
decides what the client holds. The platform registers one machine client per app at install and
converges it on what the running version declares (`machineClientEnsure`, `machineClientRemove`,
`machineClientPause` and their answers; `appMachineClientSettle` from the team's side). The
declaration travels in the deploy manifest and the permission registry, and
`pushedIssuerScopeProblems` refuses a push whose two copies disagree, so a promote's permission
diff shows a scope gained or lost (`issuerScopeChanges` in the registry diff, `issuerScopeNote`).

`apiResourceOf(origin)` is an app's API as an OAuth protected resource of its own,
`https://<host>/api` (`API_BASE_PATH`): the name an outside app asks the team auth-server for a
token by (RFC 8707 `resource`), and the audience the app admits. The issuer mints one only to an
outside app the app's tenant lists, and only an issuer that says it holds that rule
(`OUTSIDE_API_ENFORCED`) is given the API resource at all.

## App contracts (`app-contracts.ts`) {#app-contracts-app-contracts-ts}

A contract is a named set of operations, events and entities with their shapes, so two apps can fit
without naming each other. `parseContractName` reads `@<owner>/<name>@<major>` and gives the one `canonical`
spelling; the bare `<name>@<major>` is the platform's own (`PLATFORM_CONTRACT_OWNER`). `model.json`
carries what an app defines (`contracts`), serves (`offers`) and relies on (`uses`), and
`plugin: true` for one that binds to a single host. `appContractsOfManifestJson` reads them back
from a stored version.

`contract-shape.ts` is the one comparison: `contractOperationFits` and `contractEventFits` answer a
list of `ContractMisfit`, a field path and a reason, empty when the offer fits the use.
`contractUseMisfits` runs it over every member of a use, and is what both the control plane and
`substrat serve` decide a binding by. A schema
outside the comparable subset is refused at push, with the keyword named
(`contractSchemaOutsideSubset`).

An **entity** in a contract is one other apps may keep a copy of (K-75). The offer names the app's own
entity, the list a copy starts from and the event types that carry it on:

```ts
offers: {
  '@crm/account@1': {
    entities: {
      account: {
        entity: 'account',
        list: 'crm/list-accounts', // paged: { over: { entity: 'account', … }, position: true }
        events: { created: 'crm.account-created', changed: ['crm.account-renamed', 'crm.account-moved'], deleted: 'crm.account-deleted' },
      },
    },
  },
}
```

`appContractsOf` then takes the app's entities as its third argument, and refuses an offer whose
copies could go wrong: a list that hands out no stream position or cannot be called without input, an
event about another entity, an entity that can be archived or trashed, and a field the entity
declares `erasable` or `outsideText`. `emitModel` refuses one whose events the app does not export, and
`moduleManifest` one whose events are not keyed on the entity (`delivery: { key: 'entity' }` through
`deliveryDeclaredBy`; `offersDeclaredBy` lists them as the offer's `copied`). An
entity that can merge names `merged`, the event on the one that goes, and `absorbed`, the one on the
one that stays.

A use states the row and payload fields it reads, and `handles: { merge: true, erasure: true }`. An
install whose use does not say so is refused: a copy that cannot follow a removal would keep what
the other app removed. `erasure` says the copy reads an entity again when
an event of it did not arrive: an event about a person is never sent to another app, erased or not. The
events reach the app through its `imports`, as any exported event does.

## App & version registry (`registry.ts`)

The registry shapes (#31): `vertical` / `Vertical` (slug, `source`, `ownerTenant`,
declared `envSpec`, install spec — entitlements/grants/capabilities/surfaces),
`verticalVersion` (digests + admission status — so *push is not live*), the channel
records promotion moves a scope between, and `verticalOwnerPeriod` — one period of a slug's
ownership (#2501), which is what bills a past period to the builder who owned it then. An
app record also carries the `connectors` its latest push declared, and
`verticalTraceSampling` the owner's Workers trace rates (#3358), which `effectiveTraceSampling`
never lets fall below the environment's default. `builtForScope` names the one scope a plugin was
built for in the studio, and an install into any other scope is refused (D-94). `admissionReview`
ties a staff approval of a listed version to the digest of the install review it was made on.
`INSTALL_REVIEW_SOURCES` (`install-review-sources.ts`) names the deploy-manifest field each fact of
that review is read from, so the review and the ranking of a listed plugin's release read one list:
a release that grows any of those fields ranks major (D-84). A version records the platform packages
it was built with (`buildPackages`, over `BUILD_PACKAGE_NAMES`, shown by `buildPackagesLabel`), read
leniently, so a claim that does not hold is read as absent. A promote that would migrate installs
without a safety copy is refused until a person acknowledges them (K-79): `PRE_PROMOTE_COPY_SKIPPED_REASON`
names each install whose copy is skipped and why (`promoteCopySkip`, `prePromoteCopySkipsIn`), and
`PRE_PROMOTE_NO_COPY_REASON` counts the installs that get none (`promoteNoCopy`, `prePromoteNoCopyIn`).
This is what turns the scope's nullable
`vertical` string into a pinnable record. See [The platform layer](/concepts/platform).

## Deploy manifest (`deploy.ts`)

`deployManifest` — the JSON a `substrat push` sends beside the module files (D-39),
re-parsed at the control-plane trust boundary and run through the §4 sandbox contract.
`runtimeNeeds.tenantStores` may say `kind: 'relational'` or `kind: 'blob'` (the older
`blobStores` spelling is the same blob). The manifest a push sends does not: relational
stores stay in `tenantStores` and blobs stay in `blobStores`. It also carries
`scopeStores`, one platform-run object per scope, the permission registry, and
`RUNTIME_BASELINE`. Optional `modules` carries each loaded module's `{ id, permissions: [{
key, description, holder? }], ownerGrants? }` declarations. When present, the control plane
recomputes the registry's key rows at publish and refuses a disagreement; absence keeps older
CLI manifests readable and publishable. These declarations are builder-supplied. The next step
of #2446 will verify known published module manifests; third-party modules remain author-asserted.
The registry also carries `delegations` (`permissionRegistryDelegation`, #3161): a widening is a
permission change the promote checkpoint acknowledges, and `pushedDelegationProblems` refuses a
copy that says other than the modules declare. `delegationsOf` reads them back from a stored
version, `null` when the version cannot say. A push that declares `dependencies` carries them as
written, beside the `calls` and `people` they fold into, and `pushedDependencyProblems` refuses a
manifest where the two disagree. A push that declares `issuerScopes` carries them too
([machine clients](#machine-clients)).
One schema, two parses, no drift.

## Connections (`connections.ts`)

The integrations hub's store (#101): `connection` / `Connection` and `connectionStatus`,
keyed on **(tenant, app, provider)** so one vendor's host code never reaches
another's credential. A `provider` is a lowercase slug, or `<namespace>.<name>` for a
[connector that runs in the app's worker](#vertical-defined-connectors-vertical-connector-ts). A connection
is tenant-owned unless `ownerScopeId` names the scope that made it through the connection relay
(#2732): the owner is part of the live key, so two scopes can connect the same account and each
hold its own, and only the owning scope binds it. `releaseDigest` names the release an outside
connector's connection runs (#2614); it is `null` for every connector compiled into the platform.
`connectionRevoke` takes one key back from a
connection on one scope while the connection stays live, and `connectionSendTest` /
`connectionSenders` / `connectionSendTestResult` are the send test of a connection that sends
mail. `connectionConsent` is what a connection's consent covers as the provider reports it
(#2422), apart from whether its credential works. Everything here is metadata — the sealed credential never appears in these shapes. See [The connector seam](/concepts/events#the-connector-seam).

## Connectors that run in an app's worker (`vertical-connector.ts`) {#vertical-defined-connectors-vertical-connector-ts}

The vocabulary an app's own connector shares with the platform (D-64): the declaration
(`verticalConnectorDeclaration`, a `<namespace>.<name>` provider), the call the platform makes
into the app's worker (`connectorCallRequest`) and the app's answer
(`connectorCallResponse`), each parsed on both ends. The platform keeps the sealed credential,
the bindings and the connector state, and hands the app one connection's worth per call. A field
declared with `injectAs` is never part of it (D-91, `credentialForCode`): the code names the field by
reference and the platform adds the value as the request leaves, only to a request its binding admits
(`credentialBindingAdmits`, `credential-binding.ts`: hosts, methods and paths). A bound path admits a
request path only inside it in every reading of the path's one normal form (`path-normal-form`), so a
spelling the provider's server would read as another path is refused. `credentialsTheAppSees` lists the
secret fields that are handed over, which is what an install review shows.
`connectorCallTarget` (`connector-call-target.ts`) is where the router dispatches one such call.
A connector deployed as its own platform script (`firstPartyConnectorProvider`, a
plain slug) takes the same call as `connectorScriptCallRequest`, with the deployment's
`connectorScriptConfig` and never a configuration of its own, dispatched by
`connectorScriptCallTarget` with the connector's declared egress as the outbound policy.
A failed answer (`connectorCallFailure`) may say what the platform reads off a throw: the HTTP
status, who refused, and for the platform's own refusal its error code and the permission key it
names, and `retryAfterSeconds`, how long a throttling provider asked to be left alone.
`connectorCallFailureOf` reads those off a caught error, so a connector spreads its result
into the `ok: false` answer rather than throwing.

## Inbound mail (`mail-in.ts`)

What an app sees of a message mailed to one of its scopes (#2611) and what crosses the relay
when a scope asks for, rotates or gives up its address: `mailInAddress`, `mailInChange`,
`mailInRelayRequest` / `mailInRelayResult`. An address is a capability for one scope, backed by
its own `mail-in` connection; an app opts in by declaring a `mail-in` landing.
`MAIL_IN_MAX_MESSAGES_PER_HOUR` and `MAIL_IN_MAX_BYTES_PER_DAY` are an address's abuse limits,
refused at SMTP time. A team acts on its apps' addresses through the control plane with
`mailInAddressAct`, and reads a scope's `mailInStanding`. An address that Gmail is asked to forward
to holds the last forwarding confirmation Google sent it (`forwardingConfirmation`: the code to
enter in Gmail's forwarding settings, the address that asked and when) for whoever manages the
address, instead of landing it in the app; only one proven to come from Google is held, and its
link is never carried.

## Source builds (`source-build.ts`)

`sourceSnapshot` and `sourceBuildRequest` / `sourceBuildResult`: a release built from persisted
source rather than client-built uploads (D-66, `PLATFORM_FEATURE_SOURCE_BUILDS`). Paths are
repository-relative; credential and generated paths are excluded by `excludedSourcePath`, and a
snapshot is bounded by `SOURCE_BYTES_MAX` and `SOURCE_FILES_MAX`. `sourceBuilderToolchain` names the
CLI and contracts a hosted build runs with, which are the builder's, never the commit's (#3503).
A `sourceFile` carries its content as `base64`, or as a `sha256` when the builder already holds a
file with that content (`heldSourceIndex`, #4196). A hosted build's release holds at most
`RELEASE_BYTES_MAX` (24 MiB, summed over its parts), and from `RELEASE_BYTES_WARN`, half of it, the
platform files a finding before the builder would refuse it. `PLATFORM_SWITCHES` names the platform's
own switches a build depends on, each needing the one before it. The control plane sends which of them it
has on with every build request (`PLATFORM_SWITCHES_HEADER`, `platformSwitchesHeaderValue`), and the
build service refuses the request before building anything where `platformSwitchDisagreements` finds the
two apart, naming the setting.

## Scope introspection (`introspection.ts`)

The read-only "Data" window into a scope's own database (kernel-design §5.4):
`scopeTable`, `scopeTablePage` / `readScopeTableInput`, and the free-SQL `queryScope`
shapes — table-shaped and bounded, no write path to forge the spine. A caller that puts a value
it did not write into a read-only statement binds it to a `?` placeholder (`scopeQueryParams`, at
most 100, the parameters one statement takes); the console's own routes bind none.

A preview fork's copy shapes are here too: `scopeDumpSample` (the newest rows of each table, parents
first, bounded by `SCOPE_DUMP_SAMPLE_MAX_ROWS`, #3232) and `scopeCopyEstimate` (the rows a copy
would move, read before it starts). `directoryCopyByReference` / `directoryCopyReferenceCheck` are
how the directory's daily copy carries an append-only table by reference (#3325). The readout of the
newest copy (`directoryCopyReferenceReadout`) says whether it carried those tables whole, and
`directoryCopyTableSize` is each table's rows and stored bytes as the copy wrote them.

A text index whose content table is gone no longer stops a listing, an export or a copy: the page,
the estimate or the dump names it in `unreadableIndexes` (`unreadableIndex`) and leaves it out.

## Cross-app events (`vertical-events.ts`)

The edge between two apps of a tenant (#1705): the producer's release (`exportReadInput`,
`exportedBatch`, `exportedEvent`, and `withheldEvent` with its `withheldReason`, a row named
without its payload), the consumer's state (`importState`, `importCursor`), and the batch it is
handed (`importBatch`, a compare-and-set on its watermark) and what applying it did
(`importResult`). `pushedImport` (#3492) is the same batch with no watermark: an event another
app's broker pushed, which is journaled by id and moves nothing, so the pull path counts it a
duplicate. The replay lever's shapes (`importCursorMove`, `REPLAY_EFFECT`, `SKIP_EFFECT`) are here
too. See [Events & audit](/concepts/events).

## Broker relay (`broker-relay.ts`)

What one app's delivery broker hands another's through the router (K-74): `relayMessage` (an event,
a request or a reply, deduplicated by id at every hop), `relayHandoff`, `relayEnvelope` with the
caller the router writes (`brokerRelayCaller`, K-66's lines), and `relayAnswer` with its
`relayRefusal`. A relayed event's body is `relayEventBody`, one of #1705's two shapes, and a
request's outcome reaches its K-62 record operation as `relayResumeInput`.

## Routing (`routing.ts`)

The hostname map (K-26): `RouteTarget` (`hostname → (tenant, scope, app, surface,
region)` — what the environment router resolves), `hostnameBinding` / `HostnameStatus`
and its issuance/DNS records, `servingHeldUntil` (until then the router answers that the app is
temporarily unavailable, D-88), plus `declaredSurface` and `surfaceName` (a scope fronts
many surfaces — storefront + back office — from one database).

## Auth routes (`auth-routes.ts`)

`defineAuthRoutes({ name: { method, path, summary, input?, output } })` declares routes an app
serves that are not operations, so its [generated client](/reference/cli#client) can type a call to
them (#4651): a sign-up for a caller with no principal yet, or the owner claim. The handler stays
the app's own; this declares only what a client needs. A path is relative to the API base, as an
operation's `http.path` is, and each `{param}` must be a field of the input; a name is kebab-case.
What it refuses, it refuses when the module loads. `isAuthRoute(value)` tells a declared route apart.

## OpenAPI (`openapi.ts`)

`ApiCatalog` / `ApiOperationDoc` and the builder that renders an app's operation
catalog — the same Zod schemas its handlers parse — as an OpenAPI 3.1 document, so the
published contract cannot drift from the enforcement (D-22).

## Money (`money.ts`)

`money` / `Money` (decimal-string amount + ISO 4217 currency, both branded) and the
sanctioned arithmetic: `addMoney`, `mulMoney`, `moneyOf`, `addDecimal`, `mulDecimal`,
`compareDecimal`, and `mulDivDecimal` (a × b ÷ divisor rounded once, for a rate quoted per many
units) — exact micro-unit (6 dp) bigint arithmetic, half-up rounding. See
[Money](/concepts/money).

## CSV (`csv.ts`)

`csvTable(header, rows)` writes a CSV file a spreadsheet opens as data: every cell through
`csvCell`, comma-separated, CRLF after every record, as RFC 4180 has it. Excel, LibreOffice and
Google Sheets run a cell starting with `=`, `+`, `-` or `@` as a formula even when it is quoted, so
`csvCell` writes such a string, and one starting with a tab, CR or LF, with a leading `'`, then
quotes it if it holds a comma, a `"`, a CR or an LF. A string that is wholly a decimal number
(`-12.50`) is left as it is, since money is a string here; a number is written as `String(n)`;
`null` and `undefined` are an empty cell. `NaN`, `Infinity`, anything that is not a string,
number, boolean or null, and a row whose width is not the header's all throw. `boundary-lint`
rule [R13](/reference/boundary-lint) refuses cells joined by hand in module code.

## Model usage (`model-usage.ts`)

The one fact a platform-provided model call produces, and the meter built from it:

- `modelUsageLine` / `ModelUsageLine` — token counts **as the provider reported them**
  (`reported: false` and zeros when it reported none, never a token estimate that becomes a
  bill), `listUsd` computed on our side from the generated rate card (`null` for a model
  the card does not know — *unpriced*, not $0), `elapsedMs`, and `attribution`. A model
  billed by something other than tokens sends a unit line instead: `unit`
  (`modelUsageUnit`: `audio-byte`, or `request-byte` for the bytes the host sent to a decision
  model whose reply reported no usage, priced as an estimate of the input tokens at a stated
  bytes-per-token basis, #4821) and `quantity` together, with every token count
  zero (`unitIsWhole`, refused with `UNIT_MESSAGE`). A priced unit line also carries its rate,
  `listUsdPer1TUnits` (USD per 10^12 units), which must price its `quantity` at its `listUsd`
  (`unitRateIsTheLines`, refused with `UNIT_RATE_MESSAGE`). `listUsd` is one line rounded to
  six decimals, so a short clip is $0. To sum lines, sum `quantity` per rate and price that
  once with `listUsdOfUnits`.
  `UNREPORTED_MESSAGE` is what refuses a line that claims tokens it also says were
  unreported.
- `modelAttribution` / `ModelAttribution` — **fixed at five keys**: `tenant`, `scope`,
  `vertical`, `version`, `operation`. Five is the smallest per-request metadata limit
  among the providers we route through, so a sixth key would drop silently on the wire and
  break the reconciliation join for that provider only.
- `MODEL_USAGE_KIND` (`'model-usage'`) — the platform-intent kind an app raises to hand
  a line to the platform's ledger (`ctx.requestPlatform({ kind: MODEL_USAGE_KIND, payload:
  line })`). The drain refuses a line whose attribution names a different tenant or scope
  than the one being drained, and records it under the intent's own id, which is what makes
  a retried drain write nothing twice.
- `modelUsageEntry` / `ModelUsageEntry` — a line as the ledger holds it, plus the
  platform's two stamps (`id`, `requestId`).
- `modelUsageSummary` / `modelUsageSummaryRow` — meter 3, one row per (tenant, app,
  model). Money is folded with `addDecimal`, never floated, and `unpriced` counts the calls
  the rate card did not know: shown beside the money, never folded into it as $0. Calls
  priced at zero for now are left out of `billedUsd` and reported as `zeroRatedCalls` and
  `zeroRatedUsd`.
- `marginFactor(percent)` — a whole-percent margin as the exact decimal factor `mulDecimal`
  takes (`20` → `'1.2'`). `billedUsd` is `listUsd × marginFactor` applied at **read** time,
  each line at the `model-calls` row of the markup schedule (`markup.ts`) in force for its
  tenant on its own day. A schedule change is dated, so it never re-prices the days before
  it.

`modelReconciliation` / `modelReconciliationDay` / `modelReconciliationRow` set the ledger beside
the provider's own report, per day, with a `modelReconciliationStatus` for each row.

The producer side is `createModelHost` in
[`@substrat-run/vertical-host`](/reference/vertical-host).

## MCP image content (`mcp-image.ts`)

What an operation declares for a tool that answers with a picture: `mcpImage` / `McpImage`
(`{ data, mimeType }`, `data` in standard base64) for the output field,
`MCP_IMAGE_MIME_TYPES` (PNG, JPEG, GIF, WebP), and the limits the mount holds,
`MCP_IMAGE_MAX_BYTES` (1 MiB per image, decoded) and `MCP_REQUEST_IMAGES_MAX_BYTES` (4 MiB
per request). The operation names the field in `mcp: { images: [...] }`. See
[Answering with a picture](/concepts/mcp#answering-with-a-picture).

## Attachments (`attachments.ts`)

`visibility` — `'internal' | 'customer'`, the mandatory classification on every
attachment item that could reach a customer portal.

A download link (`ctx.attachments.mintDownloadUrl`) is minted from `downloadLinkMintInput`: a
`sbdl_` secret (`isDownloadLinkSecretShape`), `DOWNLOAD_LINK_DEFAULT_TTL_SECONDS` unless asked
otherwise and at most `DOWNLOAD_LINK_MAX_TTL_SECONDS`, served under `DOWNLOAD_LINK_PATH_PREFIX`
(`downloadLinkPath`). Minting and revoking are events, `ATTACHMENT_DOWNLOAD_LINK_MINTED` and
`ATTACHMENT_DOWNLOAD_LINK_REVOKED`, with their payload schemas.

## File sources (`file-source.ts`)

The vocabulary an app sees of a provider that holds files, whichever provider it is (#2499).
The first provider is the Microsoft 365 channel-files connector, which re-exports these under its
own names; a second lands on the same words.

- `fileSourceChange` / `FileSourceChange` — the change a sync lands through the app's own
  operation, one per invoke: `upsert` (new or changed, with `previousPath` on a move and a
  `content` state saying whether bytes follow), `content` (the bytes landed as an attachment, with
  the attachment it `replaces`) or `delete` (`deleted`, or `moved-out` without saying where). Every
  change is keyed by `itemId`, delivery is at least once, and a delete is only ever on that item's
  own answer — never cascaded from a folder.
- `fileSourceWriteRequest` / `FileSourceWriteRequest` — the payload of the event an app emits
  to write attachments into its bound folder. `conflict` (`fileSourceConflict`: `replace`,
  `rename` or `fail`) is required; it is never a default and the provider never picks.
- `fileSourceUpsertAnswer` — what the landing operation answers to an `upsert` whose `content` is
  `follows`: the `{ entity }` the bytes attach to.
- `FILE_SOURCE_MAX_FILES_PER_WRITE` (20), `FILE_SOURCE_MAX_FILE_BYTES` (50 MiB) and
  `FILE_SOURCE_MAX_WRITE_BYTES` (100 MiB).

The event type a write travels under stays the provider's, because it is what routes the delivery.
See [connections §6.3](https://github.com/substrat-run/substrat/blob/main/docs/architecture/connections.md#63-file-bearing-sources-the-reference-shape).

## Files kept at the customer's storage (`source-item.ts`, `source-upload.ts`)

An item of a customer's own storage can land without its bytes (`fileSourceChange` with `content: 'at-source'`),
and a person then reads or writes it at the customer's server directly, through a link valid for one object and a
few minutes (#4315). Both halves are behind switches that are off.

- **Reads** (`source-item.ts`): `sourceItemIdRefusal` holds an item id to the grammar before any provider is asked,
  `resolvedInsideRoot` judges the fence on what the connector resolved, `judgeSourceReadLink` parses the signed link
  so it names the resolved object and nothing wider, and `sourceReadResponseHeaders` binds the type and disposition
  it serves. A link lives `SOURCE_LINK_DEFAULT_TTL_SECONDS` (60), at most `SOURCE_LINK_MAX_TTL_SECONDS` (300). The
  single-use proof an operation mints carries the `sbsr_` prefix, and the relay paths and their bodies
  (`SOURCE_ITEM_PRESIGN_PATH`, `SOURCE_ITEM_PROCESS_PATH`, the redeem and settle bodies) are here too, as are the
  per-install caps (`SOURCE_READ_LINKS_PER_INSTALL_PER_HOUR` and the others).
- **Uploads** (`source-upload.ts`): `planSourceUpload` returns the plan: one `PUT` up to `SOURCE_UPLOAD_PART_BYTES` (16 MiB),
  else parts, and parts also below 16 MiB when the server has no conditional writes or its single-`PUT` limit is lower; `sourceUploadKey` builds the key from grammar segments, never from the app; `judgeSourceUploadLink`
  judges each signed upload link, a whole `PUT` or a part, by the same core as reads (`judgeSigV4Link`). A folder is bound `read` by default
  (`sourceBindingMode`, `SOURCE_BINDING_MODE_DEFAULT`), and a write needs `read-write`. Proofs carry the `sbsu_`
  prefix; the per-person and per-install limits (`SOURCE_UPLOADS_OPEN_PER_PERSON`,
  `SOURCE_UPLOAD_STARTS_PER_INSTALL_PER_HOUR` and the others) and the relay's steps (`sourceUploadStep`) are here.
  A folder's mode is kept per binding and per credential: every rotation a person or an app makes raises the
  connection's generation (`SOURCE_CREDENTIAL_GENERATION_KEY`), and `sourceBindingModeOf` reads a choice made for
  an earlier credential as `read`.
- **Asking before the bind** (`source-bind-options.ts`): a credential request may carry the options the app will
  bind the folder with (`sourceBindOptions`, plain values a page can show whole, bounded by the
  `SOURCE_BIND_OPTIONS_*` limits), so the platform's form can ask the person whether the app may upload there.
  The answer is adopted only if the binding the connector then stores is canonically those options
  (`bindOptionsEqual`).

See [Files at the source](/concepts/files-at-source).

## Calendar sources (`calendar-source.ts`)

The vocabulary an app sees of a provider that holds calendars and task lists, whichever
provider it is (#3562). The first to land it is the [iCal connector](/connectors/ics); the Google
connectors land the same words.

- `calendarEventChange` / `CalendarEventChange` — one event per invoke: `upsert` (the event as it
  stands: `title`, `start` and `end`, `allDay`, `recurrence`, `status`, `webUrl`) or `removed`
  (it left the calendar). Keyed by `eventId`, delivered at least once. A recurring event arrives
  once, with its `RRULE`/`RDATE`/`EXDATE` lines in `recurrence` and no expanded occurrences; one
  changed occurrence arrives as an event of its own, naming its `seriesId` and the
  `originalStart` it replaces, and a cancelled occurrence is one with `status: 'cancelled'`.
- `calendarTime` / `CalendarTime` — `{ date }` for a whole day, or `{ dateTime, timeZone }`: an
  RFC 3339 instant with its offset, and the zone as the source names it. An all-day `end` is the
  day after the last day.
- `taskChange` / `TaskChange` — one task per invoke: `upsert` (`title`, `notes`, `status` `open`
  or `completed`, `due`, `completedAt`, `webUrl`) or `removed`. No connector lands it yet.

## Client context (`client-context.ts`)

`clientContext` / `ClientContext` — who is on the other end of a request, as distinct
from the principal: `device` (browser, OS and `kind` — desktop, mobile, tablet, bot —
parsed out of the `User-Agent` by `parseUserAgent`), `language` (the head of
`Accept-Language`), and `geo` (country, region, city, timezone, continent). Every
collected value is nullable; `device` and `geo` are always present and `device.kind` is
`unknown` when the parser could not tell. There is no IP address. A host builds one with `clientContextOf(headers,
geo?)` and hands it to an operation as **input**; module code has no request to read.
The Cloudflare read of `request.cf` is normalised once, in
[`cloudflareClientContext`](/reference/adapter-cloudflare) — an app sees this shape
on every runtime.

## Routed geo (`routed-geo.ts`)

`RoutedGeo` — the coarse geo the [router](/platform/router) asserts to an app as
`x-substrat-geo-country` (ISO 3166-1 alpha-2), `x-substrat-geo-region` (ISO 3166-2) and
`x-substrat-geo-continent`, codes only. `routedGeo` normalises any input to codes,
`routedGeoHeaders` writes the headers (the router's writer, and a local test's), and
`routedGeoFromHeaders` reads them back through the same normaliser. The trust check is
`readRoutedGeo` in [`@substrat-run/vertical-host`](/reference/vertical-host).

## Subpaths that import nothing

The platform bundles an entry module in front of every deployed app (#1893), and this
package's root would bring every schema, and zod, with it. So what that entry and the
router need has subpaths of its own. Each imports nothing at run time but other subpaths, except
the two assistant subpaths, which take zod and the id schemas and nothing else of the root:

| Subpath | Exports |
|---|---|
| `@substrat-run/contracts/wire-headers` | the wire header names (`PLATFORM_SECRET_HEADER`, `LIVE_MODE_HEADER`, …), also exported from the root |
| `@substrat-run/contracts/invocation-record` | the invocation record the router meters a request by, and `invocationLevelOf`, also exported from the root |
| `@substrat-run/contracts/wire-auth` | `assertPlatformCall`, `PlatformCallError` and `secretMatches`: is the platform itself calling? It **fails closed with no configuration at all** — an unset secret is a refusal, never a bypass, because an open provisioning endpoint lets a stranger mint tenants inside an app. Its callers are apps (through [`@substrat-run/vertical-host`](/reference/vertical-host), which re-exports the first two), the control plane and the social relay. `secretMatches` is the constant-time compare behind it and behind `readRoutedNode` |
| `@substrat-run/contracts/wire-signing` | The Ed25519 envelope the router and the control plane are to put on a call to an app, so that a deployment holds public keys only. Proposed in RFC wire-signing. There is one version, `substrat-wire/2`, which names the caller app, caller scope and actor (K-66); an envelope in any other form is refused. The router and the control plane sign one beside the legacy headers once their own `sign` flag is on (`wireSigningOn`: exactly `on`); the platform's entry module verifies one, inert until a deployment is given key lists. `signWireEnvelope` and `importWireSigningKey` sign, `wireSigningKeyOf` imports a signer's key once per isolate, `wireSignerOf` is a signer's whole decision (`null` while its flag is off; on, sign or hand the request back whole with the reason), and `signWireRequest` puts a fresh envelope on a request about to be sent, every other header kept and a call's exact body bound; `WIRE_UNSIGNED_HEADERS` names the router headers listed as carrying no authority (the field-coverage sample, a peer call's parent request id, and the three client geo headers), and `wireUnsignedHeadersOf` the ones a request of a kind hands on (each only in the form its reader checks: one ULID, or a geo code as the router writes it); `verifyWireEnvelope` checks in one fixed order and returns the one refusal `WIRE_REFUSED` for every failure the caller caused. `wireVerificationKeys` builds the only key set it accepts, and any other throws. Also `canonicalWireEnvelope`/`parseWireEnvelope`, `wireRequestBinding`, `wireDigest`, and the `WireNonceCache` interface behind a call's required replay policy (`'none'` or a cache). What a deployment is given and writes: the setting names (`WIRE_ROUTER_KEYS_VAR`, `WIRE_PLATFORM_KEYS_VAR`, `WIRE_AUDIENCE_VAR`, `WIRE_STATE_VAR`), `wireUploadSettings` (what one upload gives a deployment: both lists, judged as the entry loads them, its own name and `WIRE_UPLOAD_STATE`, which is `dual`, with each list's key ids), `wireStateOf` (no key lists is `legacy-only`, an unknown state with keys is `dual`), `wireEndpoint` (which kind of envelope, from which issuers, a path accepts), `wireReplayOf` with its `WIRE_REPLAY_FREE_CALLS` table (a call keeps nonces unless its method is safe or the table lists it), `decodeWireEnvelope` (the verifier's own decode, nothing verified), a call's body as a `WireBodyReader` (read only once the signature, audience, time, method and target have passed), and the per-request `WireVerificationLine` with its `WIRE_OUTCOMES` and `WIRE_FAULTS`. `WIRE_PLATFORM_CALL_ONLY_PATHS` (with its prefixes) and `wirePlatformCallOnlyPath` name an app's routes that answer only a call whose platform envelope the entry verified, once the signed platform switch is on; vertical-host mounts its check from the same list. The key forms and key ids are the scope-store envelope's, through the `./scope-store-envelope` subpath it imports |
| `@substrat-run/contracts/path-forms` | `pathForms` and `collapsedPath`: a request path in every form a router could read it (Hono's decoding, `%25` kept, and fully decoded; empty and dot segments collapsed), so a check on the path and the route the router then matches read the same path. The routes dispatcher and `wireEndpoint` judge paths by it |
| `@substrat-run/contracts/path-normal-form` | `normalPath`, `decodedPath` and `PATH_DECODE_BOUND`: a path in one normal form for a check whose reader is not the one that serves the path, each segment decoded until it settles (up to the bound), then read as a lenient server could (a backslash as a slash, `;` parameters stripped, dot segments resolved, empty segments kept and then merged). A path that does not settle is cut, and has no readings. Credential bindings and the invocation log in the platform's entry module judge paths by it |
| `@substrat-run/contracts/wire-up-calls` | `WIRE_UP_CALLS`: the route paths that tell which up-calls a bundle makes with the shared credential, by family (the families themselves, `WIRE_UP_CALL_FAMILIES`, are in the root). The control plane reads a pushed bundle's text for these paths. It is never exported from the root, because the root is in every app's bundle and the table would be found there |
| `@substrat-run/contracts/routes-dispatch` | the routes-facet dispatcher's core (scope-facets.md §9), shared by the platform's own routes module and vertical-host's middleware: `dispatchToRoutesFacet`, the headers it strips and keeps (`withoutPlatformHeaders`, `withoutPlatformResponseHeaders`, `ROUTES_KEPT_PLATFORM_HEADERS`), `ROUTES_NODE_HEADER`, `ROUTES_UNMATCHED_HEADER`, and `isPlatformPath` / `isDoorPath`, which judge a path in one normal form through `./path-forms` |
| `@substrat-run/contracts/platform-host-builds` | `PLATFORM_HOST_BUILDS`, the builds of `@substrat-run/platform-host` the platform trusts, each by the sha256 of its one module and `trusted` or `revoked`, and `platformHostBuildState(digest)`; `EGRESS_GATE_HOST_FLOOR` and `gateHostState(digest)`, which the egress gate asks instead. Rows are only appended; `pnpm lint:platform-host-builds` holds them. Also exported from the root |
| `@substrat-run/contracts/outbound-match` | `matchesOutboundHost`: does a hostname match an app's declared outbound surface. Exact entries match exactly; `*.` entries match any subdomain depth but never the apex. One implementation for the egress worker, the CLI and the console |
| `@substrat-run/contracts/public-read` | D-86's public read: `publicReadRefusal` (a request admitted without a declared host only as a body-less `GET` or `HEAD` to a public host named by DNS), the headers it drops each way, its byte, time, redirect and daily ceilings, and `publicReadDeclarationOf` |
| `@substrat-run/contracts/connector-attachment-limits` | `CONNECTOR_ATTACHMENT_STREAM_MAX_BYTES` and `CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES`, the two bounds on one connector upload's file, also exported from the root |
| `@substrat-run/contracts/scope-store-envelope` · `/store-actor` · `/store-release-digest` | a scope store's signed envelope (Ed25519 over ten canonical lines, one key list per audience, the reserved store operations and their bounds); the pseudonymous person actor a store call acts for (`storePersonActor`) and the rule a driver ties a session to it by (`storeSessionActorVerdict`); and `storeDriverReleaseDigest`, the sha256 that names a store driver release, which `deploy.ts` re-exports |
| `@substrat-run/contracts/auth-diagnostics` | credential-free authentication diagnostics a provider, a host and a log reader share (`AuthCheck`, `recordAuthCheck`, `tallyAuthCheck`, its stages, outcomes and reasons). A diagnostic describes a check and grants nothing; a token, a claim or an identity has no slot |
| `@substrat-run/contracts/assistant-stream` · `/assistant-turn` | the assistant's streamed reply (`assistantStreamEvent`, `readAssistantStreamEvent`, its size bounds) and the turns a request carries, with the redaction and fitting a turn goes through before a model sees it |
| `@substrat-run/contracts/routed-geo` | the client geo the router asserts on a route (`GEO_COUNTRY_HEADER`, `GEO_REGION_HEADER`, `GEO_CONTINENT_HEADER`, `ROUTED_GEO_HEADERS`), `routedGeo`, the one normaliser that judges what the router writes and what a reader reads, `routedGeoHeaders` and `routedGeoFromHeaders`; also exported from the root |
| `@substrat-run/contracts/trace-sink` | `TraceSink`, the slot a host reads it from (`TRACE_SINK_KEY`), the plain types of a trace's head and steps, and the shared time axis (`markTraceStart`, `traceOffsetMs`) every recorder stamps a step with. `substrat dev` installs a sink; a host with none records nothing. The matching schemas (`requestTrace`, `traceStep`) are in the root |

## Versioning

The package is semver'd and every event and manifest carries explicit schema versions.
Pre-1.0, shapes change without notice; from the first shipped app onward, breaking
changes to emitted schemas are CI-diffed and linted.

## The model

One TypeScript module declares an app's entities, operations and permissions; the
compiler checks the joins between them. Full walkthrough in
[The model](/concepts/model).

| export | what it does |
|---|---|
| `defineEntities` | declares entities — `table`, `fields`, `parents`, `key`, `erasable`, `outsideText`, `erasure`. `parents` is checked against the map's own keys; `key`, `erasable` and `outsideText` against each entity's own fields, and neither of the last two may ride an event payload |
| `defineOperations(entities, permissions, engines?)` | declares operations against those entities, a declared permission set, and any composed published module registries |
| `manifestOperations(ops, { permissions, checksDeclaredElsewhere?, consumes?, delivery? })` | the operation half of the manifest — descriptions supplied, the permission key set and `events.emits` derived; a key checked but owned by a composed published module is listed under `checksDeclaredElsewhere` with its owner, and both an undescribed key and a stale exemption are load errors. `delivery` is the sender's declaration per emitted type, merged by `deliveryDeclaredBy` |
| `deliveryDeclaredBy(ops, delivery)` | `events.emits` with each declared type's `delivery`; refuses a type no operation emits, a `{ field }` key some emitter's payload lacks, and a key that is the event's subject (a key is kept where no erasure rewrites it) |
| `manifestEntities(entities, refs)` | composes the entity-referencing manifest fragments; derives `entityRelations` from each entity's `parents` |
| `permissionsUsedBy` · `eventsEmittedBy` | derive the manifest's `permissions` and `events.emits` from the operations |
| `operationInputsOf(ops)` | the `inputs` map a registration's `operations` carries — every operation's declared input schema, which the **host** parses on every path in before the guards and the handler. A module gets it from `operationsFor` in the kernel rather than calling it |
| `operationConcurrencyOf(ops)` · `operationIdempotencyOptOutsOf(ops)` · `operationImpersonationRefusalsOf(ops)` | the `concurrency` map (which entity's version each operation's `If-Match` is checked against), the operations that opted out of `Idempotency-Key`, and those no impersonation session may invoke — all derived, never written a second time |
| `emitModel` | renders the registry to deterministic JSON — the artifact `pnpm lint:model --check` gates |
| `EntityRow<T, K>` | a declared entity's row type, for `ctx.sql.query<…>` |
| `OperationImpl<Ops, Ctx>` | the handler map an operation set requires; the kernel's `operationsFor` holds a module's map to it |

`model.json` is for consumers that must not execute your code, or that want diffability. A
code generator reads the TypeScript: `z.toJSONSchema` drops `.refine()` and `.brand()`, so a
generator reading the JSON would emit validators weaker than you declared.
