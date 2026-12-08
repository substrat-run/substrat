# One dependency in place of five declarations (the spike)

Evidence for the row "One dependency in the manifest" in
[target §3](../../docs/target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency),
proposed in [one-model-for-shipped-code.md](../../docs/rfc/one-model-for-shipped-code.md) §5.4, with its
contract half in [app-contracts.md](../../docs/rfc/app-contracts.md). It asks one question: **can the
declarations an app writes about another app today be read off one dependency entry per pair of apps,
and re-emitted byte-identically, for every demo?**

Only the findings are kept here (D-82). The experiment ran from commit `850ef92ed` (full sha
`850ef92ed419a7892ca5bff1fccd972cd1fdc58b`), on the branch `ao/substrat-739/spike-one-dependency-code`,
which holds nothing else. The paths named below (`run.mts`, `run-output.txt`) are in that commit, not in
this tree.

**The short answer.** Yes for what lies between a pair, no for what does not:

1. `calls`, `people` (with `substrat.entry.people` and its time to live), `peers`, `delegations` and
   `consumes` with `from` lift into one entry per other app and lower back **byte-identically for all
   nine demos**, with no failure.
2. `events.exports`, `provides` and `requires` name no pair. An export is offered to every app, and
   `provides`/`requires` are capability strings, one of which names a connector rather than an app.
   They have no pair entry to live in. They fit app-contracts' *offers* and *uses*, so the one
   dependency replaces five declarations only together with an offers list.
3. Declared once by the dependent and derived on the other side, the pair re-emits byte-identically
   too, with two exceptions: the operations the dependent calls are not in its declarations today, and
   one admission is the serving app's own switch, which no caller can name.

## Method

One script, `run.mts`, run with `tsx` on 2026-12-08 at `origin/main` `92b687e12` (node 24.13.1), after
building only `@substrat-run/contracts`, the kernel and the two engines the demos' manifests import.
It reads every demo's `package.json` `substrat` block and every module manifest exported from its
`src/manifest.ts`, then text-scans the rest of each demo's `src/` and every engine's `src/` for a
`peers`, `delegations`, `exports` or `consumes … from` declared anywhere else. The scan found none. No
`apps/*` or `examples/` package declares anything between apps.

It tries two readings of "one dependency per pair":

| Reading | Who writes the entry | What is re-emitted from it |
|---|---|---|
| A | Each app writes one entry per other app, holding its half of the pair | That app's own `calls`, `people`, `peers`, `delegations`, `consumes.from` |
| B | Only the app that uses the other writes it, naming the operations it calls, as itself or as the person | The *serving* app's `peers` and `delegations`, with the keys read off the serving app's operations by `peersDeclaredBy` and `permissionsUsedBy`, as today |

Each re-emitted declaration is compared with today's as `JSON.stringify` output, so key order and list
order count.

## Results

### What the demos declare

Two demos declare anything between apps, and they are one pair, in both directions:

| App | Between apps |
|---|---|
| `notes` | `calls`, `people` (master `todo`, 30 s), `entry.people` (resolve, profile), `peers` (Todo, switch only), `delegations` (Todo, as the person) |
| `todo` | `calls`, `entry.refreshTokens`, `peers` (Notes, three operations) |
| `auth-server` | `provides: ['oidc-issuer']` |
| `meridian` | `requires: ['oidc-issuer', 'scrive']` |
| `ticket0` | `requires: ['oidc-issuer']` |
| `handlebar`, `manyfold`, `shop`, `tock` | nothing |

No demo exports an event or consumes one `from` another app (`lint:export-schemas` says the same:
no vertical in the repo exports yet). Those two declarations are lifted and lowered by the script, but
over nothing.

### Reading A: byte-identical, nine of nine

The lifted entries, as the script printed them:

```json
notes: {"todo":{"calls":true,"people":{"ttlSeconds":30,"resolve":"todo/resolve-person","profile":"todo/person-profile"},
         "admits":{"operations":[],"permissions":["todo-peer:admit"]},
         "asPerson":{"permissions":["note:read","note:write"],"channels":["peer"]}}}
todo:  {"notes":{"calls":true,
         "admits":{"operations":["todo/person-profile","todo/resolve-person","todo/vouch-access"],"permissions":["people:resolve","people:vouch"]}}}
```

Every declaration lowers back unchanged. Three things the lift had to carry, or could drop:

- **The order of `calls`.** Byte identity needs the order it was written in, so the lift kept it.
  Nothing reads it as ordered: `callsDeclares` (`packages/contracts/src/peer-transport.ts`) and the
  entry's `calls.includes` test membership. A dependency list can be sorted, at the price of one
  reordered line in a re-emitted `package.json`.
- **A rule that becomes a shape.** `substrat push` and the entry generator refuse a `people.master`
  that `calls` does not name (`packages/cli/src/push.ts`, `packages/cli/src/entry.ts`). In one entry the
  master *is* a called app, so the refusal has nothing left to refuse.
- **`refreshTokens`.** Todo keeps a session's token because it calls Notes as the person. It is a
  consequence of an outgoing as-the-person use, and could be derived from the entry rather than
  declared beside it. The spike kept it as an app-level field, since the entry generator reads it for
  other reasons too.

One pair already uses both properties one-model §5.4 sets per contract: Notes calls Todo as the app,
and Todo calls Notes as the person.

### Reading B: derivable, given two things the dependent does not say today

`todo.peers` and `notes.delegations`, derived from the dependents' entries, match today's byte for byte.
Two pieces are not derivable from what the dependent declares now:

- **The operations it calls.** Notes' `calls: ['todo']` names no operation: the three it calls exist
  only in Todo's `peers`. The two Todo calls as the person exist only in route code
  (`demos/todo/src/export-routes.ts`, `door.peerAs(c, 'notes', 'notes/list-notes' | 'notes/add-note')`),
  and Notes' `delegations` name keys, not operations. A dependency declared by the dependent has to
  carry its operation list, which is app-contracts' *use*.
- **The serving app's switch.** Notes' `peers` entry for Todo is `{ operations: [], permissions:
  ['todo-peer:admit'] }`: an admission with no operation, whose key is Notes' own and exists so the
  operator's peer switch stops Todo's delegated calls (#3161). Todo cannot name a key of Notes'. The
  script carried it as a server-owned fact. A platform-minted switch per binding would remove it.

### The shapes the pair exchanges, against app-contracts §4 and #3977

The five operations the pair calls, through `z.toJSONSchema`, against §4's decidable subset (objects,
arrays, strings, numbers, integers, booleans, enums, null, required and optional fields, local `$ref`):

| Member | Outside the subset |
|---|---|
| `todo/resolve-person` input, output | `anyOf` (all nullable), `minLength` |
| `todo/person-profile` input | `minLength` |
| `todo/person-profile` output | `anyOf` (nullable), `minLength` |
| `todo/vouch-access` input | `minLength` |
| `todo/vouch-access` output | `anyOf` (nullable) |
| `notes/add-note` input | `minLength` |
| `notes/add-note` output, `notes/list-notes` output | inside (`list-notes` declares no input) |

So seven of the nine schemas this one pair exchanges, the platform's own `identity.person@1` among
them, would be refused at push by §4 as written. The two keywords are `minLength` (in six schemas)
and `anyOf` (five times in four schemas, every one `anyOf [X, {type: 'null'}]`). That is exactly
#3977's nullable fields and bounds. With nullable accepted and bounds read as annotations, as #3977
proposes, all nine are inside. This pair needs no tagged union, no record and no `const`.

## What this does not answer

- **The binding.** Reading B derives the serving side in one workspace, where both apps are in reach.
  Pushed apart, the derived `peers` and `delegations` exist only once an install binds the two, which is
  the per-tenant graph one-model §5.4 names as a cost. Nothing here builds or measures that.
- **Events between apps.** No demo exports or consumes one from another app, so the event half is
  lifted over nothing.
- **More than one pair.** Every between-app declaration in the repo is one pair. A dependency graph
  with a diamond, or a plugin with two hosts, is not exercised.
- **Migration.** A period in which both spellings work, and a re-emitter that writes today's five from
  the new one, are what reading A shows to be mechanical. Neither is written.
