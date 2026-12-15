---
status: accepted
layer: plan
description: "Contracts between apps: anyone may define one, it is named by its owner as @owner/name@major, an app offers and uses contracts, and a use is matched to an offer by shape, not by name alone. Two guards: only a declared offer can match, and the tenant's admin confirms the match at install. A plugin declares that it is one, and its uses all bind to one host app that is not a plugin. Replaces a plugin naming its host app (owner question Q1 of plugin-listing.md), and is the contract half of the one dependency between apps. Records the maintainer's direction of 2026-12-04; the owner answered its eight questions on 2026-12-10 with each recommendation, and the dependency it is the contract half of is D-89."
---

# RFC: contracts between apps, named by their owner and matched by shape

> **Target architecture — this RFC proposes the contract half of a part that is not decided.** It
> would be a source of [target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency),
> the row for one dependency in the manifest, and of the plugin row of
> [target §1](../target-architecture.md#1-the-model-and-its-words). How much of either is built is
> in [target-architecture.md](../target-architecture.md) and only there.

**Status:** accepted: the owner answered C1 to C8 and the bounds question of #3977 on 2026-12-10, each with the recommendation (§10), and [D-89](../decisions/D-089-between-two-apps-there-is-one-dependency-which-names-the-contracts-used-and-how-and-an-install-binds-it.md) ratified the dependency this is the contract half of. **Direction:** the maintainer's, given on 2026-12-04 while owner question Q1
of [plugin-listing.md](plugin-listing.md) was being settled (#3611): anyone may define a contract,
it is named `@owner/name`, it is matched by shape, and the two guards in §5 hold. **Builds on:**
[D-84](../decisions/D-084-a-plugin-is-a-module-with-a-scope-the-host-s-home-scope-owns-in-an-object-of-its-own-and-where-it-runs-is-a-registration-fact.md)
(a plugin depends on its host's contracts), [one-model-for-shipped-code.md](one-model-for-shipped-code.md)
§5.4 (one dependency), §5.7 (entity contracts) and §5.13 (plugins). **Tracking:** #3535, #3611.

## 1. The question

D-84 says a plugin "declares a dependency on its host's contracts", and that this replaces D-75's
"a plugin is an app with a dependency on its host". [plugin-listing.md](plugin-listing.md) §3 still
recommended that a plugin name its host app, `substrat.plugin: { host, major }`, because no host
declares what it offers yet. That ties a plugin to one app's name and to the whole app's major. A
major of the host that changes nothing the plugin uses strands it anyway, and no other app can
host it.

This RFC proposes what a contract is, who defines it, how an app says it offers or uses one, and how
the platform decides that an offer satisfies a use. It covers a plugin and its host and, equally,
any two apps of one tenant.

It does not design the wire (K-58, K-66), the properties a dependency sets per contract (as the app
or as the person, with or without personal data, one-model §5.4), the behaviour an entity contract
promises (one-model §5.7), places in the interface (one-model §7.9), or marketplace terms.

## 2. What exists today

Every declaration between two apps today names an app, or a string nobody owns.

| Declaration | What it names | Where it is defined | What checks it |
|---|---|---|---|
| `identity.person@1` (K-63) | A question and its answer | The platform, as a constant and two Zod schemas in `@substrat-run/contracts` (`people.ts`) | The schemas, at each end. No app declares that it offers it |
| `peers` | The apps allowed to call each operation | The serving app's manifest. Todo admits Notes by name (`demos/todo/src/manifest.ts`) | The scope host, per call |
| `calls` | The apps this one calls | The calling app's `package.json` | The router and the drain |
| `events.exports` and `consumes` with `from` (#1705) | An event type and its `schemaVersion`; `from` names the producing app | The producer's model; the payload's JSON Schema is in its `model.json` | `lint:export-schemas` refuses a breaking change at an unchanged `schemaVersion` |
| `provides` / `requires` | A capability string, such as `oidc-issuer` | Nowhere: a string both sides agree on | The dashboard, at install |

So the host knows its plugins by name, which one-model §5.13 names as a cost the reference pair still
pays, and only exported events have a shape the platform compares.

## 3. A contract, and who defines it

**Anyone may define a contract**: an app, a plugin, or the platform. A contract is a named set of
members, each with a shape:

- an **operation** the offering app serves, with the JSON Schema of its input and of its output;
- an **event** the offering app emits, with the JSON Schema of its payload.

Entity contracts (one-model §5.7) and places in the interface (§7.9) are later members, not part
of this proposal.

**A contract is named by its owner**: `@<owner>/<name>@<major>`.

- `<owner>` is the registry slug of the app or plugin that defines it, as written, workspace
  prefix included. `@todo/lists@1`, `@notes/attachments@1`, `@t-abc/crm/customers@2`. The
  contract's name is the last segment, so the owner of `@t-abc/crm/customers@2` is `t-abc/crm`.
- `@substrat/…` is the platform's own. `identity.person@1` is the same contract as
  `@substrat/identity.person@1`, and both spellings are accepted (D-84: no contract a plugin and its
  host speak today changes shape).
- `<major>` names a line of the definition. A breaking change to a definition is a new major,
  served beside the old one, as K-65 says for an app.

**It is defined where the owner's model is**: in `spec/model.ts`, emitted into `model.json` beside
`exports`, and held to the declaration by `lint:model --check`, as exports are. A definition is
versioned with the code that defines it.

The name is a reference to a definition, the way an import names a package. It is not, on its own,
what decides a match (§4).

## 4. Offer, use, and a match by shape

An app declares two lists, `offers` and `uses`, in its model (C1).

- **Offers**: the contracts it serves, each with its own shape for every member. An app may offer
  its own contract or somebody else's by name. A second CRM may offer `@t-abc/crm/customers@2`.
- **Uses**: the contracts it needs, each with the shape of what it actually relies on. A use is
  usually a subset of the definition, copied from it when the code is written (a pull command can
  generate types from it, as `api.generated.ts` is generated from a model).

**A use is satisfied by an offer of the same contract name whose shape fits the use.** That is the
duck typing: the defining owner need not be involved, and the offer need not equal the definition.
It only has to carry everything the use relies on.

- **An operation.** The offer's input accepts every input the use may send: each field the offer
  requires, the use always sends, with a type the offer accepts. The offer's output carries every
  field the use reads, with the same type, and required wherever the use requires it.
- **An event.** The offer's payload carries every field the use reads, with the same type, and
  required wherever the use requires it.

The comparison runs on a subset of JSON Schema that can be decided: objects, arrays, strings,
numbers, integers, booleans, enums, null, and required or optional fields, with local `$ref`s
resolved first, as `tools/export-schema-diff.mts` already does for exported events. A contract whose
schema leaves that subset is refused at push, with the keyword named.

**The subset admits three more shapes** (#3977, owner decision 2026-12-08), because contracts
generated from real operations use them and splitting them apart would lose what callers rely on:

- **A tagged union**: a `oneOf` (or `anyOf`) whose every branch is an object with a required field
  of one `const` value, on the same key in every branch, and a different value in each branch. Two
  branches sharing a tag value are refused: a value carrying both branches' fields would satisfy
  both, which `oneOf` rejects, so a comparison by tag would accept what the schema does not.
  Branches are matched by their tag, each as an object. Where the use sends (an input), every branch the use sends is a branch the offer
  accepts. Where the use reads (an output, a payload), every branch the offer sends is a branch the
  use reads, since a branch it has never seen is a value it cannot handle.
- **A nullable field**: `anyOf [X, null]`, or `type: [X, "null"]`, with X in the subset, and `const`
  as an enum of one value. Null is matched as one more value: an offer whose output may be null does
  not fit a use that requires the field to be present and not null.
- **A record**: an object whose `additionalProperties` is a schema. Its keys are any string when it
  has no `propertyNames` or one that says only `type: "string"`, and a finite set when its
  `propertyNames` is an `enum` or a `const`; any other `propertyNames` leaves the subset. Its keys
  are compared in the same direction as its values: where the use sends, every key the use may
  send is one the offer accepts, and where the use reads, every key the offer may send is one the
  use reads. Its values are compared as a field is, as the export diff already compares them under
  `<field>[*]`.

A union whose branches carry no common tag stays outside the subset, since which branch a value is
cannot then be decided. Bounds and formats (`minimum`, `maximum`, `minLength`, `maxLength`,
`minItems`, `maxItems`, `pattern`, `format`) and `default` are annotations: a match ignores them and
a push does not refuse them (owner decision 2026-12-10, #3977). It matters at once: of the nine
schemas the one pair in the repository exchanges (Todo and Notes, `identity.person@1` among them),
seven left the subset through nullable fields and `minLength` alone (spike #4165), and with both
settled the pair can be written as contracts. Whether a contract may share `$defs` across its
operations is still open in #3977; until it is answered, a `$ref` resolves within the one schema
that carries it.

The one `dependencies` declaration (one-model §5.4) comes before the contracts (owner decision
2026-12-08).

Matching by shape changes what a version means between two apps. A host's push that keeps every
installed user's shape breaks nobody, whatever it does to the rest of the contract. A push that
breaks one is refused against the installs bound to it (§6), which is target §3's "`substrat push`
checks it against installed consumers".

### A plugin has one host

D-84 says a plugin is installed into one app of one tenant, is attached to its host's home scope and
to nothing else, and does not depend on another plugin. Contracts alone do not say that: an app's
uses could bind to several apps, and a plugin's use could bind to another plugin's offer. So:

- **An app declares that it is a plugin**, with `plugin: true` beside its offers and uses, versioned
  with the code like them (C8). Without it, an app is an app, and its uses
  may bind to installs of any number of apps.
- **A plugin's host is the app its uses bind to, and there is exactly one.** Every use of a plugin
  binds to an install of the same app, and that install's home scope is the plugin's parent in the
  placement inside the host app (K-64). The host is not a slug the plugin writes: it is whichever
  app the admin binds it to, provided that app offers everything the plugin uses.
- **A plugin's host is not a plugin.** A plugin may offer contracts, and an app may use them, as a
  host calls its plugin as the person today (#3161). A plugin may not.
- **A plugin uses at least one contract.** One that uses none has no host to be attached to.

## 5. The two guards

**Guard 1: only a declared offer can match.** Shape alone is not evidence of meaning: `{ id, name }`
fits a customer and a project alike. So an operation or an event that happens to have a fitting
shape is never a match. It matches only through an offer that names the contract. An offer
under one name never satisfies a use under another (C2).

**Guard 2: the tenant's admin confirms the match at install.** The install review of
[plugin-listing.md](plugin-listing.md) §5 (#3613) already shows the admin the host contracts a
plugin uses. It gains one row per use: the contract, the install that offers it, and that the shapes
fit. When more than one active install offers it, the admin picks one. For a plugin the admin picks
its host once, and every use binds to that install (§4). A shape cannot prove meaning,
so a person does.

## 6. The binding, and what the platform holds

**An install binds each use to one offering install.** The binding is recorded per tenant. It is
what admits a call or an import between the two, in place of a name each side writes about the
other:

- the offering app's operations in an offer carry their own permission keys, and the bound install
  is admitted to them, so a host stops listing its plugins in `peers` (one-model §5.13). The keys an
  offer opens are rendered in the host's `PERMISSIONS.md`, as `peers` are today, so the permission
  diff still shows a widened offer in the pull request that widens it;
- `calls` and `consumes.from` take the app from the binding.

Both kinds of declaration keep working until every app has moved. Nothing in this proposal removes
one.

**How the binding is recorded** (build step 3, 2026-12-10): as the caller
install's peer binding, the row #1720 introduced and K-63's people step writes, so no table is added.
The row is keyed by (tenant, caller install, app) and names one target install.

- **One app, one row, whichever of its names the row carries.** A workspace's own app is registered as
  `<workspace>/<name>`, while an app calling it declares the bare name. The row is written under the name
  the caller's running version declares in `calls`, so its calls find it, and under the registered name
  where it declares none, or where the declared name already means another app: one it holds a row for, or
  one registered as exactly that name. Every read finds the row under either name, and writing it under one takes the
  row under the other along (kernel `peerBindingName`, `peerBindingFor`, `peerBindingWrite`).
- A plugin's uses all bind to one install, so a plugin holds one row, for its host's app.
- An app holds one row per app whose install it binds a use to. Uses that would need two different
  installs of ONE app cannot be held by one row, and the install is refused, naming both installs and
  the contracts, rather than one row overwriting the other. The admin picks one install of that app
  for every contract it offers.
- A use is bound to one install, the last one a person picked. Picking another app's install that offers
  a contract the app uses takes that contract off the row that held it, so a plugin moved to another
  host on the panel has that one host, and the old one no longer admits it. The old row stays as the
  app's pick for calls. The install's binding moves nothing: it is refused while another install holds
  the contract.
- A row the install already holds is never replaced by a binding: a different choice is refused, and
  the binding is moved on the app's peers panel, as a peer binding is today.
- Picking an install on that panel binds the contracts the app's running version uses and that
  install offers with a fitting shape, and no other. A contract a later version adds is admitted once
  a person picks the install again: a person confirms a match (guard 2), an update does not.
- Both ends are active when the row is written; the plan counts only active installs. A row whose
  target was archived stops working and stays, and binding to the same install again makes it work.
- The retire guard reads the same row: an install is not archived while a live install whose running
  version uses a contract the first one offers holds a row naming it that carries the contract and is not
  invalidated. The same holds for an app's own request to archive one of its installs, and for moving
  an install onto another app, since the row names the app its target runs.
- The dashboard's install makes the binding as its last step, after the people step, with the
  admin's choice where one is needed. The install route judges the preflight's plan by the same
  decision first, so an install the binding would refuse is refused before anything is made; a
  refusal at the step itself (something moved since, or a resume) is recorded on the step and the
  install completes, as the people step's does.
- **The people master and the contract choice are one choice where they come from one app**, since both are
  the one row: at install and at resume the dashboard answers either from the other, and refuses two
  installs of that app before anything is made (`oneInstallChoice`). A plugin's people come from its host,
  whichever of the master's names that app has.
- The offering install converges on the directory's rows. A binding records its contracts on its row,
  and every reconcile and provision of an install carries the live bindings to it: its deployment
  writes or revives a marker for each, tombstones every other, and seats the offered keys. A seated key
  is never taken back, and admits nothing without its marker. The install's receipt keeps the list that
  was delivered, and an install whose receipt names another list than the directory holds is reconciled
  by the next pass, so a delivery that failed, a caller archived and back, and a binding cleared and
  made again all arrive the same way. A suspended caller stays listed, since its calls are refused
  before any door.
- A removal reads the guard's answer before its first write (`GET …/bound-installs`), since it clears
  more than the scope: the dashboard's row, the issuer's registrations, the hostnames. Retiring archives
  before it releases a hostname, so a refused install keeps serving. Deleting a team takes the plugins
  down before their host.

**What the platform refuses:**

| When | Refused |
|---|---|
| Push | A use naming a contract whose definition the pushing workspace cannot see, or whose use does not fit the definition it names |
| Push | An offer of a contract whose definition it does not fit (C4) |
| Push | A schema outside the comparable subset |
| Push | A plugin that declares no use: it has no host (§4) |
| Push of a new version | An offer that no longer fits a use bound to it in some tenant, naming the tenant's install and the field |
| Install | An app with a use that no active install in the tenant offers with a fitting shape, naming the contract |
| Install | A plugin whose uses would bind to installs of more than one app, naming the apps. Its host is one install, which offers everything it uses |
| Install | A plugin with a use bound to an install of a plugin, naming that install (D-84: a plugin does not depend on another plugin) |
| Retire, or move onto another app | An install while a live install is bound to one of its offers, naming that install. It is the answer `adopt-major` gives about the apps a move would break |

**Visibility** follows the app that defines a contract. A listed app's definitions can be used by
anyone. A private app's can be used only within its owner's workspace, and anyone else asking is
told it is unknown, never that it is private.

This is also the answer to owner question Q2 of [plugin-listing.md](plugin-listing.md) (owner
decision 2026-12-10): a third party can write a plugin against exactly what a listed host offers,
and nothing else, and the host's publisher does not limit who does. The store's approval of the
listing and the installing admin's confirmation are what protect a tenant.

## 7. What a shape cannot carry

- **Meaning.** The name and the admin's confirmation carry it (§5).
- **Behaviour**: ordering, lifecycle, gaps, merge and erasure. The entity contracts of one-model §5.7
  promise those, and a consumer that does not handle merge and erasure is not installed. Not part
  of this proposal.
- **A synchronous hook.** There is none (D-84): a plugin stops a write of its host only through a
  step the host declares.
- **Places in the interface** (one-model §7.9).

## 8. Where this sits in the one dependency

One-model §5.4 replaces `calls`, `peers`, exported and consumed events, `provides` and `requires`,
and `delegations` with one dependency per pair of apps, with properties set per contract. This RFC
proposes the contract half of it: what a contract is, its name, and the match. The other half is the
properties a use sets (as the app or as the person, with or without personal data), which stays in
§5.4. Uses are the dependency's "to" side. For a plugin, the marker of §4 (C8) and its uses take the
place of plugin-listing.md's `substrat.plugin: { host, major }`, which is not built: the marker says
that the app is a plugin, and its host is the one app its uses bind to, not a slug it writes.

## 9. What gets worse

- **Authors copy a shape.** A use carries the shape it relies on, and an author has to keep it in
  step with their code. A generated type from the definition takes most of that away.
- **The schema subset.** A contract cannot use what the comparison cannot decide, such as a union of
  objects with no common tag. Tagged unions, nullable fields and records are in it (§4).
- **The comparison must be right.** A false "fits" is a production break the platform promised to
  prevent. It needs its own tests, mutation-tested, before anything refuses on it.
- **The platform keeps a graph.** Bindings per tenant are state the platform keeps consistent, which
  it does not do today (one-model §5.4's cost).
- **Duck typing can still admit the wrong host.** Guard 1 narrows it to apps that claim the
  contract, and guard 2 puts a person in front of it. Neither is a proof.

## 10. Owner questions

The owner took each recommendation as the answer on 2026-12-10, C8 with the marker spelled
`plugin: true`.

| | Question | Answer |
|---|---|---|
| C1 | Where offers and uses are declared, and what the fields are called | In the model (`spec/model.ts`), emitted into `model.json` and carried by the manifest, as `offers` and `uses`. The model is where operations and events are declared, so a contract's members are already in reach there |
| C2 | Whether an offer under one name may satisfy a use under another, by shape alone | No. A match needs the same contract name (guard 1). An app that fits another's contract says so by offering it |
| C3 | How the owner is spelled for a workspace-prefixed slug | The registry slug as written (`@t-abc/crm/customers@2`), the contract's name being the last segment |
| C4 | Whether an offer of somebody else's contract has to fit that contract's definition | Yes, when the definition is visible to the offering workspace. Otherwise the claim to offer it says nothing a user can rely on |
| C5 | What the major means once matching is by shape | It names a line of the definition, and a breaking change to a definition is a new major. Two installs still match on shape within it |
| C6 | How the platform's own contracts are spelled | `@substrat/…`, with `identity.person@1` accepted as `@substrat/identity.person@1` |
| C7 | Who may use a private app's contract | Its owner's workspace only. Anyone else is told it is unknown |
| C8 | Where an app declares that it is a plugin | Beside its offers and uses (C1), as one marker, `plugin: true`, the manifest carries and the platform reads back from the stored manifest of the version an install binds. It says only that the app is a plugin; the host is whichever one app the plugin's uses bind to (§4) |

## 11. Build steps

Each is filed as its own issue and labelled `dibs`. None waits for facets or scope types.

1. **The declarations**: a contract's definition, offers and uses in the model, emitted into
   `model.json` and carried by the manifest, refused at push when malformed or outside the subset,
   and the plugin marker with its refusal of a plugin that uses nothing. Needs C1, C3, C6 and C8.
2. **The comparison**: one function, shared by push and install, mutation-tested, reusing what
   `tools/export-schema-diff.mts` does with `$ref`s. Needs C2 and C4.
3. **The install refusal, the binding and the retire guard** (#3611, rewritten onto contracts),
   with a plugin's two refusals: uses bound to more than one app, and a use bound to a plugin. The
   first pair is Todo offering `@substrat/identity.person@1` and Notes using it.
4. **The push check against bound installs.** After 2 and 3. Built 2026-12-10: both control-plane
   push routes refuse, before the upload, a version whose offer no longer fits, or no longer
   offers, a use bound to one of the app's installs in any tenant, where the version running now
   did fit it; a confined pusher is shown its own workspace's installs and the others as a count.
5. **Admission by binding**: an offer's operations admit the bound install, and a host stops naming
   its plugins in `peers`. After 3. Built in two parts. The first is the door: a module manifest's
   `offers` (each offered contract's operations and the keys they check, `offersDeclaredBy`), its
   section in `PERMISSIONS.md`, and both hosts admitting an install bound for an offered contract
   by a `bound:<contract>` marker on the host's scope naming the caller's install. The second is
   the control plane seating that marker and the offered keys when it binds, and taking both back
   when it unbinds or retires the caller. Todo offering and Notes using
   `@substrat/identity.person@1` is declared ahead of it, with Todo still naming Notes in `peers`
   until the binding admits it.
6. **The install review row** (#3613). After 3.
