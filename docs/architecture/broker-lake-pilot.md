---
status: historical
layer: plan
description: The protocol that proved one controlled event of the pilot app reached the lake through its broker, once, sealed and within seconds, with the drain shipping nothing. A record: the pilot is signed off and its check removed.
---

# The broker-to-lake pilot: proving one event

**Status:** **historical**. The pilot is signed off, and the lake has been live since 12 December
2026. Its read-only check (`scripts/lake-pilot-check.mjs`), the preflight beside it and their
rules are removed, with the staff comparison its latency check read (`GET
/api/delivery-broker/comparison`), in the PR that deleted the broker's shadow recorder (K-74). The
payload-shape rule outlived it, in `scripts/lake/seal-rules.mjs`, for the seal census and
`demos/todo/test/lake-seal.test.ts`. What follows is the protocol as it was run.

#3472 makes the lake one subscriber of the delivery broker (K-74). The code is on `main` behind
switches that are off by default ([target-architecture.md](../target-architecture.md), the row "The
lake becomes a subscriber of the broker"), and production configuration binds the broker's
delivery-events stream for **one pilot app** (`BROKER_DELIVERY_LAKE_APPS` in
`apps/control-plane/wrangler.jsonc`). What is missing is evidence from a deployed app. This
document is the protocol that produces it for a single controlled event, after the next release.
It does not switch anything on; the steps that do are marked **owner's step**, and are not
performed by whoever runs the checks.

The issue's done-when, in five claims, each with the read that settles it:

| Claim | Settled by | Check |
|---|---|---|
| The broker owns the scope's lake, and its intents | the staff readiness read (`GET /api/delivery-broker/retirement-readiness`) | `ownership` |
| The event is in the lake exactly once | `kernel.events`, by the event's id | `once` |
| Its payload is sealed per subject on the new path | the lake row's payload shape (never its content) | `sealed` |
| It shipped within seconds of commit | the staff comparison (`GET /api/delivery-broker/comparison`, one scope, since the trial began): commit to `drained_at` | `latency` |
| The drain shipped nothing for it | ownership, plus a ship younger than every other driver's hold | `drain-idle` |
| The broker neither retried it into a dead letter nor lost it | `kernel.broker_deliveries`, by message id | `delivery-events` |

`node scripts/lake-pilot-check.mjs` runs all of them. Its rules are
`scripts/lake/pilot-judge.mjs`, tested by `pnpm test:lake-pilot` in CI.

## 1. Why this runs against production, read-only

The lake has no test twin: one bucket, and `pnpm lint:broker-delivery-lake` refuses the
delivery-events stream in any environment but production. The TEST environment therefore proves
nothing about shipping. The pieces are held by the test suites: `packages/contract-tests/src/broker-lake-suite.ts`
on both adapters (switch off, one sealed ship, one owner, switch-back), and the workerd regression
from the uploaded app's binding to the stream (#3846). What is left is behaviour on the deployed
path, which only production has. So everything below that the checker does is a read, and
everything that changes production (a switch, a serve, the event itself) is an owner's step.

## 2. Preconditions

All of these hold before the controlled event (section 4). The checker verifies the ones marked ✓; the rest are confirmed
by the owner, who records the answer in the pilot's issue.

`node scripts/lake-pilot-preflight.mjs --tenant <id or team slug> --app <team>/<slug>` reads the ones
the staff session can see before any event exists. It picks the quietest primary scope of the install, and names its
`servingRef` and serving version. It reports the broker's mode and whose the scope's intents and lake are, judges whether
the serving script can carry the delivery-events binding, and lists the steps still owed, each marked with who owes it.
Its rules are `scripts/lake/pilot-preflight.mjs`, tested beside the checker's by `pnpm test:lake-pilot`. It reads no
secrets file and no Cloudflare credential, so precondition 5 stays the owner's read. Pass that read's output with
`--bindings <file>`. Without it, a serving version uploaded before production carried the stream setting is reported
as owing a serve, and a later one as unread. Pass `--event-type <type>` to check the controlled event against the
serving version's declared events. It writes nothing and switches nothing; exit 0 means ready, 1 a step is owed, 2 a
read is missing.

1. **The release.** `0.234.0` (`@substrat-run/kernel` and `@substrat-run/control-plane-api`,
   3 December 2026, Version PR #3839), the first to carry #3830's pilot configuration
   (`.changeset/delivery-lake-single-app.md`), or any later one. Its deploy puts that configuration
   on the production control plane. For `drain-idle`, verify the deployed control plane also
   separates broker intent and lake kicks and holds young events individually in mixed batches.
   Confirm the production control-plane deploy from that release run finished green.
2. **The pilot pair.** One tenant and app: the app is the one `BROKER_DELIVERY_LAKE_APPS` names,
   and the tenant is one that has an active production install of it. Pick **one scope** of that
   install that is quiet (no other traffic expected for the trial's half hour). Write the three ids
   down; this document does not name them.
3. **The switches (owner's step).** On the production control plane, set outside the checked-in
   configuration:
   - `DELIVERY_BROKER_LAKE` includes `<tenant id>:<registry app id>`. The scope is live by itself
     once its running version hands everything to the broker (K-74); no setting makes it so.
   - `LAKE_PAYLOAD_SEAL` is unset or `on` (sealed), not `off`.
   ✓ `ownership` fails unless the scope reads `mode: live`, `intents: broker`, `lake: broker`.
   `DELIVERY_BROKER_LAKE_ENVIRONMENTS` stays unset: this pilot is production's install only.
   Whether `LAKE_PAYLOAD_SEAL` seals cannot be read from outside; `sealed` is how it shows.
4. **A serve after the release (owner's step).** The pilot app is served in place (or promoted)
   after the release's control-plane deploy, so its serving script carries the delivery-events
   binding and the platform's broker. ✓ `ownership` fails if the serving version's
   `platformBroker` is not `true`.
5. **The binding is on the serving script (owner's read).** With a Cloudflare credential that can
   read Workers scripts, and the scope's serving script from its directory record
   (`GET /api/tenants/<tenant>/scopes/<scope>` → `servingRef`):

   ```sh
   curl -s -H "Authorization: Bearer $TOKEN" \
     "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/workers/dispatch/namespaces/substrat-verticals/scripts/$SERVING_REF/bindings" \
     | jq -c '.result[] | select(.type == "pipelines") | {name, type}'
   ```

   Expected: exactly `{"name":"SUBSTRAT_BROKER_DELIVERY_LAKE","type":"pipelines"}`. The `jq` keeps
   names and types only. Without this read, a clean pilot's delivery-events check passes on an empty
   table, which proves nothing about the stream.
6. **The checker can read.** A built `@substrat-run/control-plane-api`
   (`pnpm --filter @substrat-run/control-plane-api build`), the lake's read-only query token in the
   secrets file as `scripts/lake-sql-smoke.mjs` reads it, and a staff `substrat login` session (both
   staff reads refuse a service token).

## 3. The controlled event

**One operation, one event, one synthetic subject.** Choose an operation of the pilot app that
emits exactly one event whose `piiClass` is not `none` and that carries a `subjectId`, acting on a
record made for the trial (a test person, never a real one). An event classified `none` proves
nothing about sealing, and the checker answers `inconclusive` for it. A synthetic subject is also
the rollback for a sealing failure: if the payload lands in clear text, what lands is test data.

### 3.1 When the pilot app emits nothing classified: the seal pair

The pilot app's events are all classified `none`, so its controlled event leaves `sealed`
unproven. Sealing is then proven on a **second pair**, run by the same steps beside the first:
a Todo install (`demos/todo`, the platform's own reference demo) in a platform-owned tenant, with
one quiet scope.

- **The controlled event** is `todo/join` by a test person, signed in with a test account and
  with no invitation waiting for that address. It commits exactly one event,
  `todo.owner-joined`, classified `pseudonymous`, whose subject is the person joining: a synthetic
  subject by construction. `demos/todo/test/lake-seal.test.ts` runs that operation through the
  broker's lake receiver, the control plane's ship and the production stream sink, and judges the
  row the stream took with this checker's rules: `once` and `sealed` pass with sealing on, and
  `sealed` fails with it off.
- **The switches (owner's step)**: the Todo pair's entry in `DELIVERY_BROKER_LAKE`, beside the
  pilot pair's, and `LAKE_PAYLOAD_SEAL` not `off`. That last
  switch is deployment-wide: it seals every classified payload the deployment ships to the lake, by
  the drain and the broker alike. Sealing is its default (sealing costs no reader anything, since
  the lake gateway returns no payload), and setting it `off` is an owner's decision.
- **The checker** is the same command with the Todo pair's tenant, app and scope. This pair
  settles `ownership`, `once`, `sealed`, `latency` and `drain-idle`. Its `delivery-events` passes on
  an empty table unless Todo's script binds the delivery-events stream, and
  `BROKER_DELIVERY_LAKE_APPS` names only the pilot app, so that claim stays the pilot pair's.

There is no narrower seal switch, and the code does not add one: a seal scoped to one tenant or
app would still leave the pilot app's events unclassified, so it could not produce this proof, and
it would add a state in which an erasure reaches some tenants' lake copies and not others'.

**In TEST** the control plane binds no lake stream, so it never tells a scope that its lake is the
broker's: the join commits its classified event with its subject, the scope hands it off live to
the recorder alone, and nothing ships it. TEST rehearses the person, the operation and the broker
switches, never the seal.

## 4. Steps

Times are UTC; the checker prints UTC. T0 is the commit. Pass `--committed-at <T0>` from T0 on: until
the event's lake row is in, it is the only commit time the checker has, and without one it answers
`unproven` (exit 2) rather than judging an empty lake or comparison.

| When | Who | What | Expected |
|---|---|---|---|
| before T0 | checker | `node scripts/lake-pilot-check.mjs --tenant <t> --app <app> --scope <s> --since <T0 − 1 min>` | `ownership` ✓. Every event check unproven (no event yet). Exit 2. |
| T0 | **owner** | Run the controlled operation once, in the pilot scope. Note the time and, if the response names it, the event id. | One commit. |
| T0 + 1 min | checker | Same command, adding `--committed-at <T0>`. | `once` pending (the lake shows a row up to ~6 min after its ship). Exit 2. A `delivery-events` row this early is a retry: note it. |
| T0 + 7 min | checker | Same command with `--committed-at <T0>`. Pass `--event <id>` if the response named it, or let the checker pick the scope's only event. If other events are present, narrow `--since` only if they all preceded the probe. | `once` ✓, `sealed` ✓, `delivery-events` ✓. `latency` and `drain-idle` pending (the comparison counts an event 20 min after commit). Exit 2. |
| T0 + 21 min | checker | Same command, with `--committed-at <T0>` and `--json` for the record. | Every required check ✓. `PASS`, exit 0. Attach the JSON to the pilot's issue. |

## 5. Pass and fail

**Pass** is the checker's `PASS` at T0 + 21 min, together with precondition 5's binding read:

- `ownership`: the scope's mode is `live`, intents and lake both `broker`, `platformBroker: true`.
- `once`: one row in `kernel.events` with the event's id, in the scope asked about.
- `sealed`: the payload is `{"__sealed": {keyId, ciphertext}}` and nothing else.
- `latency`: commit to `drained_at` at most **60 s**. The comparison must come from the requested
  scope's serving deployment and name the controlled event as its only event (`event.onlyMessageId`).
  An older broker that omits the id, a busy scope or an incomplete window leaves latency unproven.
  `--event` selects the exact lake row. If the comparison window still has more than one event,
  repeat in a quiet scope to prove the latency and delivery path.
  One lake-receiver attempt watches about 15 s
  for its ship to land, so a figure near that means one retry; over 60 s is a fail to look into
  even when the rest passes.
- `drain-idle`: the ship came less than **10 minutes** after commit. For a scope whose lake the
  broker owns, the `*/15` pass hands the scope to its drain object and ships nothing, and every
  drain that is not the broker's own ask leaves events younger than `BROKER_LIVE_HOLD_MS` (10 min)
  alone, even when it ships an older event from the same batch. A broker's intent kick does not
  lift the lake hold when kicks are coalesced. Ownership plus a younger ship is therefore the
  broker's ask. The event's lake row carries no driver field.
- `delivery-events`: no row for the message (a clean delivery writes none), or retries with no
  dead letter.

`delivery-stream` is informational: whether the app has any delivery event in the lake within 14
days. A clean pilot leaves it empty, and only the binding read says the stream is wired.

**Fail**, and what each most likely means:

| Check fails | Most likely | Next read |
|---|---|---|
| `ownership`: `lake-not-switched` | the `DELIVERY_BROKER_LAKE` entry is missing or misspelled (it must be the registry app id, `<team>/<slug>`) | the switches, owner's step |
| `ownership`: `not-switched` | the scope is not live: its running version is not recorded as handing everything to the broker | a serve of a version that does, owner's step |
| `ownership`: `pushed-before-broker`, `platformBroker` false | the app was not served after the release | precondition 4 |
| `once`: no row after 6 min | the broker's ask was declined or failed | the broker's dead letters for the scope (dashboard), `delivery-events` |
| `once`: two rows | shipped twice: one owner was not one | stop the pilot (rollback), keep the JSON |
| `sealed`: `clear` | `LAKE_PAYLOAD_SEAL` is `off` | rollback; the row holds the synthetic subject's data |
| `latency` or `drain-idle`: over 10 min, or `drainOnly` | the scope did not hand the event off with the lake owed, and the drain shipped it after the hold: the app's kernel predates the lake receiver | the app's kernel pin |
| `delivery-events`: dead letter | the ship was asked and never landed | the dead letter's attempts and status |

## 6. Rollback (owner's steps)

Each reverses on its own, in this order, and none needs a deploy of the control plane except the
last:

1. **Hand the lake back to the drain**: remove the entry from `DELIVERY_BROKER_LAKE`. The
   broker's next ask is answered `declined`, and the drain ships the scope again from its next
   run (the `*/15` pass, or the scope's own wake). Nothing is lost: an event either carries the
   stamp or is shipped by the drain, and the stamp is the ownership test.
2. **Stop the broker being live**, if wanted: serve a version not recorded as handing everything
   to the broker. This is not scoped to the pair. Serving moves the app's serving pointer, and every
   scope on that serving script runs what the pointer names, in every tenant, so each of those
   installs changes its running version and its broker mode with it. Before this step the owner
   lists the other installs on the app's serving script and accepts the change for each. Step 1 is
   the rollback scoped to the pair. Once a scope is no longer live, the drain is the path for its
   intents again at its next wake, and the broker hands back what it owed.
3. **Unbind the delivery-events stream**: a PR narrowing `BROKER_DELIVERY_LAKE_APPS` (or removing
   `BROKER_DELIVERY_LAKE_STREAM`), its release, then a serve of the app. Version scripts keep the
   binding until replaced or reaped. Clearing the list while the stream is set makes every app
   eligible, so narrow it rather than empty it.

Rows already in the lake stay: the table is append-only. A duplicate row is collapsed by the lake
gateway, which pages by id. A clear-text payload stays readable to whoever reads the table
with the query token; with a synthetic subject that is test data, which is why section 3 asks
for one.

## 7. After a pass

The pilot proves one app's path, not the fleet's. Widening `DELIVERY_BROKER_LAKE` or
`BROKER_DELIVERY_LAKE_APPS` is a separate decision, and the target document's row records the
pilot's result when it is in.
