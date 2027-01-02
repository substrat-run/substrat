# Wire envelope keys — runbook

The router and the control plane sign what they send a deployed vertical with Ed25519
([RFC wire-signing](../docs/rfc/wire-signing.md),
[K-58](../docs/decisions/K-058-a-call-from-the-platform-to-a-vertical-carries-an-ed25519-envelope-and-a-deployed-vertical-holds-public-keys-only.md)).
This page covers making those keys, storing them, giving deployments the public lists, turning
signing on and off, checking a set, rotating a key, and what to do when one leaks. The tool is `pnpm wire-keys` (`tools/wire-keys.mts`),
the scope-store key tool ([store-keys.md](./store-keys.md)) run over the wire's two issuers: every
check, refusal and rule about where a private key may be written is the same.

> **Status.** K-58 is *proposed*, not ratified. What this page describes is the code on `main`:
> the signers and the uploader (RFC §9, step 2, follow-ons 2 and 3), and the fleet walk (follow-on
> 4). Once both public lists are set, the control plane gives every deployment them at its next upload
> or when the walk reaches it; until then a signer sends envelopes that are carried and ignored. If K-58 changes before it
> is ratified, this page changes with it.

## The six values

| Env file key | What it is | Secret | Held by |
|---|---|---|---|
| `WIRE_ROUTER_KEY` | The `router` issuer's private key: Ed25519 in the 48-byte PKCS8 v1 form, base64url | **yes** | the router alone |
| `WIRE_PLATFORM_KEY` | The `platform` issuer's private key, same format | **yes** | the control plane alone |
| `WIRE_ROUTER_PUBLIC_KEYS` | The `router` public keys: raw 32-byte Ed25519, base64url, comma-separated, the key in use and a standby | no | the control plane, which uploads deployments |
| `WIRE_PLATFORM_PUBLIC_KEYS` | The `platform` public keys, same format | no | the same |

These are their own pairs, never the store keys (RFC Q1): a leaked key then opens one channel, and
each can rotate without the other. A key listed for both issuers is refused wherever the lists are
loaded, so the router's key can never sign as the platform. Every other rule is the store's
([store-keys.md](./store-keys.md#the-four-values)).

Both private keys are required in a deployed environment. Signing has no switch (K-66): each signer
signs every call it makes with its key, and one with no usable key refuses every call. See
[There is no off](#there-is-no-off).

## The standby key

Each list carries, beside the key in use, a **standby** public key whose private half is held
offline (RFC §6). It is in every deployment's list before any environment may go `signed-only`, so
a signer whose key leaks, or that cannot sign, switches to the standby at once and nothing is
refused. `doctor` warns while a list holds no standby beside the signer's key.

Keep the standby's generated file offline, in the password manager, and never on a worker until it
is needed.

## First provisioning

Public keys go out before private keys, and signing goes on last. Test environment first.

1. Generate four pairs, each to its own file outside any work tree:
   `pnpm wire-keys generate --issuer router --out ~/keys/wire-router.key`, then
   `~/keys/wire-router-standby.key`, and the same two for `--issuer platform`. Stderr shows each
   public key and kid.
2. Put **only** the public keys in the env file: `WIRE_ROUTER_PUBLIC_KEYS=<in use>,<standby>` and
   `WIRE_PLATFORM_PUBLIC_KEYS=<in use>,<standby>`. Leave both private keys blank.
   `pnpm wire-keys doctor --env <env> --key-file ~/keys/wire-router.key --key-file ~/keys/wire-platform.key`
   reports the two private keys as unset, which is expected here, and must report nothing else.
3. Push the lists: `node scripts/secrets.mjs push --env <env> --only control-plane`, and deploy the
   control plane. From then on every upload gives its deployment the lists
   ([Giving deployments their lists](#giving-deployments-their-lists)); in `dual` that changes nothing it serves.
4. Paste the two in-use lines in as `WIRE_ROUTER_KEY=` and `WIRE_PLATFORM_KEY=`, then delete those
   two files. Move the standby files to the password manager and delete them locally.
   `pnpm wire-keys doctor --env <env>` must now print `✓ ok`.
5. Push the signers' keys **before** deploying a release that signs: `node scripts/secrets.mjs push --env <env>
   --only router` and `--only control-plane`, then deploy both, the router first. `push` refuses while
   either key is blank, since a signer with no key reaches no app.

**Check after step 5**, from the environment's Workers Logs: the router's `router: 'request'` lines
for dispatched requests carry `wire: 'signed'`, a peer invocation writes `router: 'wire-sign'` with
`outcome: 'signed'`, and the control plane writes `substrat: 'wire-sign'` lines with
`outcome: 'signed'`. Any `failed` names its reason (`unset`, a key-form refusal such as
`not-pkcs8-v1`, `claims`, or `error`), and each signer also writes a `wire-sign-refused` line: what it
could not sign was not sent.

## Giving deployments their lists

The control plane gives a deployment the two lists, its own name and the state `dual` every time it
uploads it (a version's push, or the serve a promote does), once both lists are set. There is no
setting that narrows it to some apps: the rollout setting that did (`WIRE_KEYS_ROLLOUT`) is gone. A
value of it left on a control plane is harmless, since this release reads nothing by that name, and it
is left in place: it is the way back, because a control plane rolled back to an older release reads it
again. Keep it until the soak after this release's deploy has ended, then delete it.

With neither list set, an environment signs nothing: uploads give nothing and record `unconfigured`,
which is not a refusal. One list without the other, or lists that would not load at a deployment, give
nothing and say why in the control plane's error log (`substrat: 'wire-upload'`) and its operational
failures (`deploy.wire-upload`): the upload checks them with the function the entry loads them with
and names the problem, never a key. Every upload records what it gave, or why it gave nothing, for the
readiness report (RFC §7).

Check from the environment's Workers Logs, once the signers sign: the entry's `substrat: 'wire'` lines
for a re-uploaded vertical read `signed-accepted` with no `reason` and no `fault`, and the control plane
wrote no `wire-upload` line for it. A deployment no upload has reached since keeps none, and serves as
before.

There is no `off`. Deleting both lists from the control plane (`pnpm exec wrangler secret delete`, from
`apps/control-plane`) stops later uploads giving them, and takes nothing back from a deployment already
given them, which keeps them until it is uploaded again. **Never while an app's withdrawal is on, or any
script is `signed-only`**: the next upload of that app gives no lists and so no values of its own, and its
entry refuses every request ([Withdrawing the shared credentials from an app](#withdrawing-the-shared-credentials-from-an-app)).

- A vertical's **serving script** is uploaded again at its next promote, which takes its lists back.
- A **version's own script** (the one a preview of that version is routed to) is uploaded once, at
  its push, and no upload reaches it again.

So neither deleting the lists nor dropping a key from them withdraws that key from a script already
given it: **the fleet walk** does (below), except from a script that holds a door with props, which an
upload brings. Run it after every change to a list.

## The fleet walk

The walk brings every **live** script (each vertical's serving script, its earlier majors', and the one
each scope of it runs on: a version's own script, or a named environment's) to what the control plane
gives now: the two lists, the
script's own name and `dual`, or none of them where the control plane holds no list. It changes those four
settings through the runtime's script-settings endpoint and nothing else. Every other binding goes
back as it was read, and secrets are never read or sent. It does not upload any script again.

An old version's script that no scope is bound to is not walked, and not in the readiness report:
nothing is routed to it. It keeps the lists and the state its upload gave it, so **after a preview is
bound to a version pushed before the last walk, walk again.** An archived scope does not make its script
live; walk again after one is brought back to a version's own script.

It is a person's act, run a pass at a time, and **a dry run unless told otherwise**. **Do not run it
while a push or a promote of a vertical it will reach is in flight.** In this order:

1. **Dry run.** Walk the fleet without `apply`, following `next` until it is `null`:

   ```sh
   curl -sS -X POST "$CONTROL_PLANE/wire-auth/walk" -H 'content-type: application/json' \
     <your staff sign-in> -d '{"limit": 25}'
   # then -d '{"limit": 25, "cursor": "<next from the previous answer>"}' until next is null
   ```

2. **Read the report.** Every script should be `current`, `unrecorded` or `would-change`, and each
   `would-change` should name only the settings you meant to change. Stop on any `failed` and read
   its operational failure first.
3. **Apply with a small limit.** One short pass: `-d '{"apply": true, "limit": 3}'`. Check that
   each script is `updated` and that its `recordWireAuth` row in the admin log says what you expect.
4. **Run that pass again to confirm.** The same scripts should now read `current`, with no call made.
5. **Only then widen.** Apply with a larger limit, following `next` until it is `null`.
6. **End with a confirming pass.** Walk the whole fleet once more with `"confirm": true` (dry, or with
   `apply` to bring back what it finds). A confirming pass reads every recorded script again rather
   than trusting its record, so every script should read `unchanged`. It does not read a `held`
   script, nor a `skipped` or `unrecorded` one: deal with each of those first (release or push again).
   **It is mandatory before any key is dropped from a list**, and after break-glass. The readiness
   report (below) counts only an applied confirming walk (`"confirm": true, "apply": true`), whole
   from the start of the fleet to `next: null`, with no other applied pass after it.

It takes a staff sign-in, never a service token, like the store driver release writes. Each pass
writes a `walkWireAuth` row to the admin log. Each script it changes writes its `recordWireAuth` row
with its new record. Each script it could not do is an operational failure (`wire-walk`) naming the
script and the reason, and the pass goes on to the next one. What each script's answer means:

| Action | Meaning |
|---|---|
| `current` | Its record already says it carries what is given now. Not read. |
| `unrecorded` | No record, and nothing to give it. Not read. |
| `unchanged` | Read, and it already carries it. Applied, its record is refreshed. |
| `would-change` | A dry run: these settings would change. |
| `updated` | Changed, read back, and recorded. |
| `held` | An earlier pass held it, below. Not read. |
| `skipped` | Not given lists, with `reason`: `no-entry`, a script with no record that runs without the platform's entry, so nothing in it verifies. Push it again. Until then each pass that reaches it reads its modules back again. Or `no-manifest`, a script with no record whose version was uploaded before manifests were stored, so the walk can't tell. It stays as it is until it is pushed again. |
| `failed` | Not done, with `reason`. `props-unread`: it takes an upload, below. |

In an environment whose control plane holds no list, a pass makes no call to the runtime at all
(unless it is a confirming pass). A dry run only reads: it files no operational failure and releases
nothing.

**A held script.** When the read after an update differs from what was written (`verify`, naming the
binding names that differ, never a value), or the served version moved under the update
(`serve-in-flight`), the walk marks the script's record held. Later passes leave it alone until a
person has looked. Read the operational failure, check the script, then either push or promote it
again (the upload writes a fresh record) or name it in a pass: `"release": ["<script>"]`.

**An unidentified script.** A write sends back the bindings it read, so the walk never writes from a
read it cannot recognise as the script's own: an empty list, one carrying neither `SUBSTRAT_VERTICAL`
nor `SUBSTRAT_VERSION_ID`, or one naming another vertical or version. That script fails as
`unidentified` and nothing is written, in a dry run too (which files nothing), and a held one stays
held: a release never records it current. Read its bindings in the Cloudflare dashboard before
anything else. If they are gone, push it again (or delete it). If they are there, the read was a
momentary one: release it. A script uploaded before either setting existed carries neither, and is
pushed again before a walk can write it.

**A script whose doors cannot be written back.** Cloudflare's settings read never shows the props of a
service binding, and an upload gives a script several that carry them (the drain door
`SUBSTRAT_SCOPE_PROMPTS`, the egress gate). A write would leave such a door naming no app, so a script
that holds one is never written. If its settings match what is given now, it is `unchanged` and confirmed
like any other. If they differ, it fails as `props-unread`, and the answer's `differs` and the operational
failure say what it carries and what it would be given: its state, its name and its key ids, never a key.
An applied pass also records what it carries, so the readiness report shows the script as confirmed and out
of date. A script whose settings cannot be read as an upload gives them is not recorded and stays unconfirmed.

**So a walk brings no new key list to such a script, and no way back to `dual`: only an upload does.** A key
rotation, dropping a leaked key and the way back from `signed-only` each take a push or promote of every app
that holds a door. A version's own script, which no push reaches again, takes a re-upload: the re-upload is done
per app, by a person on staff. So neither moving its installs nor deleting it is needed to take a dropped
key off it. Run the walk first: an upload follows what the newest applied walk gave. Read which scripts are
left from a dry confirming pass.

**Other writers.** A script's bindings are also written by its uploads and by a store attached to one
of its scopes. **Do not run the walk while a push or a promote of the same vertical is in flight**,
and always finish with a confirming pass, which re-reads every recorded script that is not held (step 6).

**Refused settings.** While a list does not load, or one is set without the other, every pass is
refused (409) before it walks anything, dry or applied, and its `walkWireAuth` row says why (the
setting and the problem, never a key). Fix the setting, push and deploy the control plane, then walk.

When a key must stop being trusted, take the break-glass path below. A script the walk has not
reached yet still trusts the key. The admin log's `recordWireAuth` rows name each script given lists
and the key ids of each list; the readiness report (below) reads the records themselves.

A read of the records (`listWireAuth`) is always one page and names its reach: one tenant's
verticals or the whole fleet. A tenant reach follows the vertical's current owner, resolved when the
read runs: the tenant that owns the slug then reads every record held for it, and one that no longer
owns it reads none. A record is written only for a registered vertical (a record for a slug the
registry does not hold is refused, `not_found`), so a new registrant of a slug reads only what was
recorded since it registered. Apart from a whole-directory restore, which replaces the owners and the
records together from one dump, an owner changes only by deleting the vertical, which removes its
records, and registering the slug again.

## The readiness report

**Run it before any flip to `signed-only`, any key drop and any withdrawal of the shared credential,
and read every page.** Its `signed-only` gate is **enforced** (RFC follow-on 7): the walk and every
upload give `signed-only` only while that gate holds, script by script ([The flip to signed-only](#the-flip-to-signed-only)),
so the report shows what they will say, with the cutover counts it judged (`counts`) and the flip's
state (`downChannel`). Its tally splits the requests accepted on the legacy credential alone by the
endpoint class the entry judged each as (`counts.tally.legacyAcceptedByKind`: `route`, `call`), never by
path, which an outside caller chooses: a `route` there is a router request that went without an envelope,
a `call` one from the platform. A key drop and the withdrawal are **advisory**: it tells the person doing the
step what still blocks it, and no tooling enforces those yet. It is read-only: it reads the registry,
the capability records, the walk's `walkWireAuth` rows and, once per page, the cutover counts from the
logs. It reads no script unless asked for its bindings (below), walks nothing and writes nothing; its record reads leave their access-log rows.
It takes a staff sign-in, never a service token, and is paged like the walk (`limit` 1 to 50, a value
outside that is refused rather than clamped; follow `next` until it is `null`):

```sh
curl -sS -X POST "$CONTROL_PLANE/wire-auth/readiness" -H 'content-type: application/json' \
  <your staff sign-in> -d '{"limit": 25}'
# before a key drop, name the key's issuer and id, and when the control plane's list stopped naming it:
#   -d '{"limit": 25, "keyDrop": {"issuer": "router", "kid": "<key id>", "since": "<ISO 8601 instant>"}}'
# then the same body with "cursor": "<next from the previous answer>" until next is null
```

`since` is required for a key drop, and refused when it is missing, not an instant, or in the future;
the report echoes it back. Each page lists its scripts and four lists of blockers: `signedOnly`,
`keyDrop` (only when one is asked about), `credentialWithdrawal` and `version2`. A gate is clear only when no
page, from the start of the fleet, lists a blocker for it. Every reason is a fixed sentence, naming at
most a setting or a vertical, never a key, a key id or a tenant.

- **Which scripts hold values of their own (`perDeployment`).** Each script says, from its record, whether
  the uploader gave it values of its own in place of the shared credentials: `true`, `false`, or absent when
  its record is unknown. A flag, never the digest. Each page also counts them (`perDeployment.holding`,
  `shared`, `unknown`); the fleet's count is the sum over every page. A script under `shared`
  keeps the shared credentials until an upload that can hold values of its own reaches it (below).

- **Without the cutover counts (`counts: false`).** The counts are most of a first page's work. Left out,
  `counts`, and the first page's `faults`, say they were not read (never zero) and every gate is blocked
  on it, so this is for reading the scripts, never for judging a flip, a drop or a withdrawal.

- **A page can hold fewer than `limit` scripts.** One that has run long ends early and answers `next`, so
  walk by `next` until it is `null`, as for a full page.

- **Whether signals for reads are bound (`bindings: true`).** Asked for, a page also reads each of its
  scripts' settings, one call per script and so at most `limit`, a few at a time, and each script says `readSignalsBound`:
  `true` when its settings hold the plain-text `SUBSTRAT_READ_SIGNALS` binding the uploader gives an app it
  binds signals for (K-78), `false` when they do not, absent when they could not be read or were not
  answered in time (`readSignalsUnread` says which; ask for the page again). Judged by the
  binding's name and type, never its value. The page counts them (`readSignals.bound`, `unbound`, `unknown`,
  and `reads`, the settings calls it made). Not asked, it makes no such call. A control plane with no
  script-settings endpoint answers `501` rather than a page that reads as unbound:
  `-d '{"limit": 25, "bindings": true}'`.

- **The faults (`faults`).** The first page says which script and version wrote the `fault` lines in
  `counts`: each row's kind, its time buckets, and what the entry did with the call (`answer`):
  `handed-on` to the app, or `503` before the app ran. Advisory: no gate reads it.
  - **Its window is at most 24 hours.** Where the cutover window is longer (a week unless set), `counts`
    covers all of it and `faults` only the last 24 hours, so an older fault in `counts` has no row here.
    Ask for the day it was in: `-d '{"faults": {"hours": 24, "until": "<ISO 8601 instant>"}}'` answers the
    `hours` (1 to 24) ending at `until`, back to the 7 days of lines the log store keeps, and one query
    is all it costs. A shorter window is more often counted exactly, and the same clock a day earlier
    shows whether a number is new.
  - **Read its marks first.** `sampled`: every number is an estimate. `complete: false`: the log store cut
    its answer short, so rows may be missing and the totals low. `unread`: nothing was read, which is
    never none. `unlisted`: how many rows were read and left out, past the 200 largest. `complete` can
    be `true` beside it: the totals count those rows, but `rows` is not then every script.
  - The rows name scripts: do not paste them in public.
- **Unknown blocks.** A script with no record, one the walk holds, and one it could not verify are
  `unknown`, and block every gate. Release or push them again, then walk and confirm.
- **Confirmed.** A record is trusted as current only when it was written after the last applied
  confirming walk began (step 6 of the walk). When that walk cannot be found whole in the admin log
  (no such walk, a gap between its passes, a refused or failed pass, an applied pass that was not a
  confirming one after it, a row the report cannot read, or a walk longer than the rows it reads), the
  confirmation is unknown, and `signed-only` and every key drop are blocked until a confirming walk
  runs again. For a key drop, that walk must also have begun after `since`.
- **Version 2 (`version2`).** What blocks the signers sending `substrat-wire/2` (K-66, #3373): each
  script whose record says its entry verifies version 1 only (`envelope: 1`), which refuses a version 2
  envelope as malformed, plus every unknown or unconfirmed record and an unknown confirming walk, as
  for every gate. A script uploaded without the entry verifies nothing and is not listed. It has no
  standing blocker and reads no setting. Since W9 both signers send only version 2, so this list
  must be empty before a W9 build is deployed: [Version 2 only (W9)](#version-2-only-w9).
- **What blocks `signed-only` fleet-wide.** No route is left unsigned by design any more (the streamed
  attachment upload, `POST /internal/connector-attachment-stream`, is signed with a stream marker,
  RFC §3.6, Q5). The cutover counts (§8) are blockers of kind `counters` until an applied walk has
  admitted the flip, and only when nothing can be judged: no reader, unread, sampled, cut short, or no
  signed call accepted. What a script's own lines say is a blocker on that script, by name, one for each
  kind of line with its count over the window; it holds that script and no other. A list
  with no standby key is a `settings` blocker, as is a control plane holding no list. A script whose
  entry cannot verify a stream marker, or whose record does not say its bundle carries the nonce store
  (`nonceStore`), is named on its own, and blocks `signed-only` until it is pushed again on a release
  that has it. A streamed attachment read (`GET
  /internal/connector-attachment/:id`) is not among them: its request has no body and is signed like
  any call, and only its response streams.
- **The down-channel on the credential withdrawal.** Until an applied walk has given `signed-only`, one
  fleet-wide blocker says the down-channel is not flipped; after it, each script still `dual` is named.
  Everything that blocks `signed-only` blocks the withdrawal too: a script that does not carry
  and verify signed calls (one given no lists, one without a
  standby, one unconfirmed) still needs the shared credential.
- **The versions that hold the withdrawal back by their up-calls.** Each upload records the up-calls
  its bundle can make with the shared credential, read from the route paths its modules write as text
  (a path assembled at run time is not seen)
  (`WIRE_UP_CALLS` in contracts, by family: `drain-prompt`, `email-relay`, `consent`,
  `connection-relay`, `synchronous-read`, `mail-in`, `social-relay-self`), and the walk carries that
  forward. `synchronous-read` over-counts: since decision (d)(2) such a read on the worker's own
  request path may leave the credential out, which the text cannot show, so read the counters for it. Each page
  lists every script's `upCalls`, and the withdrawal names each script that can make one, with the
  families. The routes of every family but `drain-prompt` no longer take the shared credential (K-58
  step 7), so a version that still names one is refused there and loses nothing more by the withdrawal:
  the 410 or 403 it gets is in the `relay-refused` lines. A record written before uploads read them is named as unknown: push it again. These are
  the versions step 7 waits for, by name.
- **The up-calls that arrive** (K-58 step 7, W3). The control plane writes an `up-call` line for every
  call a credential-gated route lets in. Each page reads, over the cutover window, the calls let in on
  the shared credential from a public origin, by the script serving the scope each named and by family
  (`upCallsArrived` on each script; `upCallCounts` on the page). A script's up-call reason then says
  which of its families `arrived` and which are `named, not called`, and a script whose text names
  none is still named when calls arrived for it. Calls that named a scope no script was found serving
  hold the withdrawal fleet-wide, as do counts that are unread, cut short or sampled. Platform calls
  (a service binding's origin) are not counted. Calls on a script's own Q10 value are listed apart, in
  `upCallsOnOwnValue` on each script: they hold nothing, because withdrawing the shared credential does
  not stop them. Calls let in on the gateway's proof (the synchronous reads, `social-relay/self` and the
  source-item routes) are listed in `upCallsOnProof` and hold nothing either. A route may only be removed
  when none of the three lists names one of its calls, on every page, and `upCallCounts` counts none that
  named no script (`unattributed`, and `unattributedOnProof` for those on the proof).
- **A retirement date for a version that will not be pushed again** (#3374 decision (c)). Staff set
  it with `POST /verticals/:slug/versions/:id/retirement` and `{ "retiresAt": "<instant>" }` (the
  staff client's `setVersionRetirement`). The route answers 501 unless the control plane's
  `VERSION_RETIREMENT` is `on`, which it is not by default. The date is at least 90 days out, and it is
  never moved earlier or cleared: a later date is accepted, and the same date again records nothing.
  Each change is an admin-log row (`setVersionRetirement`, before and after). The date is shown, never
  mailed: on the owner's version list on the app's Deployments tab, and in the release notice of
  every install that runs the version. Nothing happens at the date yet.
- **The re-wrap of a version that will not be pushed again** (#3374 decision (c), Q10). A person posts
  `POST /verticals/:slug/rewrap` with `{}` for a dry run, which lists the app's serving scripts (the
  current one, then each earlier major's), then each version's own script a live scope runs on (a
  preview, or an install never moved onto the serving script; `versionScript: true`, as the fleet walk
  finds them), and what it would do to each: `would-rewrap` for a script
  whose record says it makes up-calls with the shared credential, `already`, `not-needed`,
  `no-record` (walk first), `no-lists` or `no-nonce-store` (push it again). `{ "apply": true }` answers 501 unless the control plane's
  `VERSION_REWRAP` is `on`, which it is not by default. Applied, each `would-rewrap` serving script is
  served again in place, running the version it runs now, and each version's own script is uploaded
  again onto itself as its push uploaded it (the same bytes, judged against the version's digest, its
  push's class set and no migration; nothing about the version, its scopes or the serving moves), both
  with the current platform entry and two values minted for that script alone in place of the two
  legacy credentials. Its capability record keeps their
  digests, never the values, and the control plane accepts the platform one only for the scopes that
  script serves. **Apply only once the router and the control plane sign every call they make to it**
  (every answer says so): a script holding values of its own refuses a call no envelope proves. A
  later push or serve of the script gives it new values of its own where its bundle can hold them, and
  the shared ones where it cannot (below). A named environment's script is not reached: its next serve
  decides the same way.
- **Refused settings are reported alone.** While a list does not load, or one is set without the
  other, the report names that refusal: fix it first.
- **As of the records, not live.** The answer is as of each record's recorded time: run the
  confirming pass immediately before any flip or drop, and run the report after it. Every page says
  so (`asOf`).

## Withdrawing the shared credentials from an app

K-58 step 7 (W6). There is no setting: every upload of a script (a push, a promote, a serve, a
re-serve, an environment's serve, a store attach, a version script's re-upload) whose record proves the
envelope can carry every call gives that script two values minted for it alone in place of the two
shared legacy credentials, as the re-wrap does. Its capability record keeps their digests, never the
values. The platform entry hands the app's own checks that value for a call an envelope proved, and the
control plane accepts the app's up-calls on it for the scopes that script serves.

- **Only where the entry verifies and the lists are given.** A script whose entry would verify nothing,
  or that is given no lists, keeps the shared ones: it could be reached on nothing else.
- **An app that keeps no nonces holds values of its own too.** In `dual` the entry hands on a call that an
  envelope proves but for its nonce with the script's own value, and counts the fault (`no-nonce-store`),
  so the app is reached as before. What `signed-only` asks besides is still asked there.
- **A script that does not qualify keeps the shared values, and says so.** One
  `wire-own-values-kept-shared` line names the script and why, once per script and reason in a control
  plane isolate. Not a refusal: an app built before any of this keeps its way in.
- **A script already holding values of its own** is given new ones by name on a store attach, a version
  script's re-upload and the re-wrap; an upload that could not hold them is refused (409, nothing
  uploaded) rather than carry the shared ones onto it. A push or promote of a bundle that cannot hold
  them gives its serving script the shared ones back, with the line.
- **Every upload, not only the serving one**: a version's own script at its push (what an install bound
  to that version, a preview of it and a named environment before its first serve run on), and an
  environment's script at its serve. A version pushed before this release keeps the shared ones, since
  no upload reaches it again; the readiness report still names it, and only the re-wrap of a version's
  own script or a version script re-upload can give it values of its own.
- **It needs both signers signing**: a script holding values of its own refuses a call no envelope
  proves, `dual` or not. That is why this release comes after the one that took signing's switch away
  (K-66), and why the old `WIRE_SIGN` secret stays on both signers until this release is past its
  rollback window.
- **Check it:** one request to the app answers as before, and its `wire` line reads
  `signed-accepted` with `legacy: invalid` (the router still sends the shared value, which no longer
  matches). The control plane's `up-call` lines for its scopes read `admitted: per-deployment`.
- **The record names the values before the script holds them.** Each upload that gives values of its
  own first writes the script's record naming their digests, and is refused with nothing sent (503) when
  that write fails; an upload that then fails puts the record back. So no script holds values no record
  names, which would have its calls to the platform refused and be recorded as shared by the next walk.
  The one exception is a new app's first push, whose slug is registered after its script is uploaded:
  nothing runs under it yet. One case is left: an upload that fails after Cloudflare took the script (no
  answer in time, say) puts back the old digests while the script holds the new values, and its calls to
  the platform are refused until it is uploaded again. Keeping the new digests instead would be wrong for
  the same time in the other direction, and most failures come before the change, so the record is put
  back. The remedy is another upload of that script (a push, or serving it again), which mints and names
  afresh.
- **Every upload opens a short window**, on every push and promote across the fleet, from the record
  write before the upload until about 5 seconds after it: the record names only the new digests from
  that write, so the outgoing script's up-calls with its own values are refused from then on, and an
  isolate of the control plane reads the digests again on an unknown value at most every 5 seconds, so
  for about that long after the upload the new script's up-calls that carry no dispatch proof (drain prompts and other
  calls from inside a Durable Object) may answer 401. A 401 that outlasts it is a broken withdrawal;
  the first ones are not.
- **Router requests that go without an envelope are refused.** Until the signers send the envelope alone
  (below), two kinds of route leave the router without one: one to a path the entry reads as internal,
  and one whose signing failed, which writes a `wire-sign-failed` line. A script holding values of its
  own refuses both, and from this release that is every script that qualifies. `wire-sign-failed` is the
  line to watch.
- **A script given the shared values back says so.** The `wire-own-values-kept-shared` line carries
  `own-values-given-back` first among its reasons when the script held values of its own before the
  upload, and the readiness report lists the script by its up-calls.
- **The old setting.** `WIRE_CREDENTIAL_WITHDRAW` (a secret) and `WIRE_OWN_VALUES` (its
  committed line) are read by nothing on this release. Keep the line in the release before it, and the
  secret on the worker, until this release is past its rollback window: a control plane rolled back below
  it reads them again, and without them it stops minting.

## The signers send the envelope alone

K-58 step 7, the signers' half: the router and the control plane send no shared value to any deployment,
and the calls down need neither. A route, a peer invocation, a broker relay, a connector call, a
store-proof ask and every call the control plane makes go on their envelope, and the entry of the script
they reach hands the app that script's own value. What cannot be signed is refused (503,
`wire-sign-refused`) and not sent. The setting that did this per app (`WIRE_LEGACY_WITHHOLD`) is gone. A
region node, and a binding outside the dispatch namespace, are handed the node as plain headers and no
credential.

- **Before deploying this release**, every script either signer can reach must carry an entry that verifies
  and hold the key lists: a serving script, each version an install, a preview or an environment runs, each
  environment's script. The readiness report says it per script (`status: verifies`, right after a
  confirming walk). One without is not handed a proven request, and its own checks **refuse it: that app
  is down.** A missing entry takes a push, the re-wrap, or its installs moved first. A missing or outdated list
  takes a push too, wherever the script holds a service binding whose props its upload gave it, as the drain
  door (`SUBSTRAT_SCOPE_PROMPTS`) is: Cloudflare's settings read does not show props, so the walk writes
  nothing there, reports the script as `props-unread` and leaves it unconfirmed. The walk gives a list only
  to a script without such a binding. One whose settings already match is confirmed either way. Values of its own do not decide: a script still on the shared pair is served, since
  its entry hands the app whatever values the script holds. One exception: an entry uploaded by a control
  plane older than 0.262.0, in an app that keeps no nonces, refuses such a call; push it again.
- **`verifies` alone is not enough.** It says an entry and lists are there, not that the entry is new enough.
  On the release before, the shared value beside the envelope saves every envelope an older entry refuses, and
  this release sends none. So on the same report, every page: `blockers.version2` and `blockers.mcpLineCaller`
  name no script, and no reason in `blockers.signedOnly` is about the stream marker. An entry that verifies
  version 1 only refuses every call; one without the stream marker, each streamed attachment upload; one
  without the MCP caller row, possibly the MCP line's delivery. **The fleet walk cures none of the three**: a
  push does, or the re-wrap.
- **On the release before**, for a full day: the `wire` lines of every script that had a request read
  `signed-accepted`, none `legacy-accepted` and no `keys` fault, and `wire-sign-failed` reads zero.
  `WIRE_LEGACY_WITHHOLD` there does the same per app, and one setting undoes it.
- **The two signers may go in either order**: each stops on its own, and the other still sends both.
- **Check it:** the apps answer as before, and the same lines read `legacy: absent`. Any
  `wire-sign-refused` line is a call that did not happen.
- **A public request to an app's internal paths**, which no signer signs as a route, is answered 404 by
  the router and never reaches the app.
- **Undo:** roll that worker back. The release before sends the shared values again at once, and nothing is
  pushed again. That holds **only while `ROUTER_SECRET` and `PLATFORM_SECRET` are still on the workers**,
  so keep them until this release is past its rollback window. The release before still reads
  `WIRE_LEGACY_WITHHOLD`, and sends nothing shared to an app it names: unset it, or set it to `off`, on both
  workers before the rollback.

## No door takes the shared credential

K-58 step 7, the doors' half. Two doors of the platform still took the value every script once shared, and
no longer do. The drain prompt (`/internal/drain-scope`) is opened by the value minted for the script that
serves the named scope, and the social relay's `/internal/*` by the control plane's own binding
(`PlatformCalls`). Anyone else is refused (403, `forbidden`) and told what to do; an app on a version that
holds only the shared value is told to push again.

- **Before deploying this release**, for a full week: no `up-call` line reads `admitted: credential` from a
  public origin (`wireUpCallCounts` in the readiness report counts them), and the control plane and the
  relay are both bound through the door (`SOCIAL_RELAY_CALLS`, committed in `wrangler.jsonc`, and a relay
  deployed since it exists). A version that still asks on the shared value does not lose work if it is
  missed: its intents wait for the scheduled pass instead of running within seconds.
- **Order:** the control plane first, then the social relay. Each stops on its own.
- **Check it:** intents are still drained within seconds, a `POST /social-relay/reconcile` delivers, and the
  control plane's log holds no 403 on `/internal/drain-scope` from an app that is not being looked at.
- **Undo:** roll that worker back, at once and with nothing pushed again, while `PLATFORM_SECRET` is still on
  both workers.

## The drain prompts without the credential

A script's scopes, sweeper and delivery broker ask the control plane to drain a scope. Where the
control plane names its own Worker service as the door, every upload and in-place serve binds the drain
door (`SUBSTRAT_SCOPE_PROMPTS`, #3374) with the app in the binding's props, and a script whose
`@substrat-run/adapter-cloudflare` knows the door asks over it and sends no credential.

Two names can say it, and the var wins:

- **`SCOPE_PROMPTS_WORKER`**, a var in `apps/control-plane/wrangler.jsonc`: an environment states its own
  Worker's name there. TEST's line is committed; production states its line once the door has answered
  in TEST. `test/scope-prompts.test.ts` pins the committed value, so a change to the line changes that
  test too.
- **`SCOPE_PROMPTS_SERVICE`**, the secret the var replaces, read only where the var is absent (the control
  plane warns once that it used it). Keep it where it is set until production states its line: a control
  plane rolled back to a build from before the var reads only the secret.

A value that is empty or not a Worker service name binds nothing, and the control plane warns once.

- **When.** Only after a control plane that serves `ScopePrompts` is deployed: before that, an ask over
  the binding has nothing to answer it. It reaches a script at its next upload, so nothing changes
  until then.
- **Check.** Push one app. Its record in the readiness report no longer names `drain-prompt` among its
  up-calls, and its `up-call` lines of that family stop while its intents are still drained.
- **Revert.** State `SCOPE_PROMPTS_WORKER` as an empty string (`""`), deploy the control plane, then serve
  the app again: the upload leaves the binding out, and the script asks on its own value. Taking the
  var's line out is not a revert while the secret is set, since the control plane falls back to the
  secret and keeps binding the door; only the line out and the secret deleted together do the same as the
  empty string. Either way the config test is edited with it. A script that still holds the door keeps
  working meanwhile, since the control plane answers it whatever the setting says.

## Version 2 only (W9)

K-66's second envelope version is the only one either signer sends and the only one an entry admits.
Version 1, and the three settings that switched between them, are gone: the router's
`WIRE_SIGN_VERSION` and `MCP_LINE_CALLER`, and the control plane's `WIRE_SIGN_VERSION` and
`WIRE_ENVELOPE_MIN`. Nothing reads them any more.

- **What each call names.** A peer invocation and a broker relay name the calling app and scope from
  the router's own dispatch, never from the caller's request, and the actor `app`, or `person:` and
  the SHA-256 of the exact `onBehalf` token the call carries. A connector call or probe names no caller
  and the actor `platform`. A route names no caller, except a delivery on the internal MCP line, which
  names the master app, its scope and the person whose bearer it carries (K-66 amended, #4149). Every
  call the control plane makes names no caller and the actor `platform`, K-66's `(platform, call)`
  row. A receiver reads the caller and the actor through `wireVerifiedCallerOf`.
- **There is no unsigned call.** The signers' `WIRE_SIGN` switch is gone (K-66): every call is signed,
  beside the shared credential while that remains.
- **It never falls back.** A call a signer cannot sign is refused, not sent, with a
  `wire-sign-refused` line naming the reason: `unset`, a key form's refusal, `claims`, and for the
  control plane `stream-unlisted` (a streamed call to a route `WIRE_UNSIGNED_ROUTES` does not list) or
  `stream-meta` (a streamed upload whose metadata header does not name its size, tenant and scope). A
  route the router cannot sign still goes with its legacy headers, as it always has.
- **A W9 entry refuses version 1**, as `malformed` (the wire line's `reason`). In `dual` a valid shared
  credential beside it still serves the request, as every refusal there does; in `signed-only` it is
  the one refusal. An entry uploaded before W9 still reads both versions until its app is pushed
  again. That admits nothing new, since no signer sends version 1, so no setting is given to such a
  script and no walk is needed for it.
- **The flip needs an entry that reads version 2.** A script whose record says `envelope: 1` is held
  at `dual`, with why, until it is pushed again.

**Before a W9 router or control plane is deployed**, all of these, read right after a confirming pass:

1. Both signers have sent only version 2 for a week (K-66), or for the shorter time the owner agrees
   to: no `envelope: 1` across the fleet's wire lines in that time, and **no envelope refused** in the
   cutover window outside the noise of a client that sent nothing (an entry that cannot read a version
   refuses it as `version` or `malformed`). Set `WIRE_CUTOVER_WINDOW_HOURS` to that time first, so the
   report reads the counts over it.
2. Every script verifies version 2. Save every page of the readiness report, in order, one file each
   (the `curl` above, `> page-1.json`, then the same with each page's `next` as the `cursor`), then:

   ```sh
   pnpm wire-keys version2-preflight page-1.json page-2.json …
   pnpm wire-keys version2-preflight --mcp-line page-1.json page-2.json …
   ```

   Each reads only those files: no network, no setting, no key. It exits 0 and recommends the deploy
   only for a whole walk, every page read, from the start of the fleet to its end with no page missing
   or repeated, judged against one confirming walk, with no blocker and every script known and
   confirmed, and with each page's cutover counts read whole and unsampled and showing no refused
   envelope (step 1's lines, as the records cannot show them). Anything else exits 1 and prints each reason to hold. The second answers for the MCP
   line's caller row: an entry built before the amendment refuses that row as `caller`, and only a new
   push clears one, since a walk changes no code. It holds on a page saved before the report listed
   the row.

**After both are deployed**, delete the four settings nothing reads (`wrangler secret delete`, on each
worker and environment), so a later reader does not take them for switches.

**Revert** is a rollback of the router or the control plane to the build before W9, with its settings
still in place: delete them only once the W9 builds have run a day.

## The flip to signed-only

RFC step 5 and follow-on 7: an environment's down-channel moves from `dual` to `signed-only`, where a
deployment accepts a call down only on a valid envelope. **The shared credential stays injected**: the
up-channel still uses it, and only step 7 withdraws it.

- **There is no setting** (K-58 (c)). A person asks for the flip in the walk's own body,
  `POST /wire-auth/walk` with `{ "apply": true, "downChannel": "signed-only" }`, and that walk makes it. A
  walk asking nothing follows the newest applied pass: `dual` until one admitted the flip, and
  `signed-only` after, so a routine walk never moves the channel either way. A script the walk cannot write
  ([why](#the-fleet-walk)) takes the way back from its next upload. It does not take the flip forward: an
  upload leaves a script whose record says `dual` as it is, so for now such a script stays `dual`.
- **Before deploying the first build without the setting**, read in each environment what the newest applied
  walk gave: `GET /admin-log?action=walkWireAuth&order=desc`, the first row whose `after.apply` is `true`, its
  `after.downChannel`. This build follows that record where the build before it followed the secret: if it
  reads `signed-only` while the secret was already deleted (a revert whose walk never ran), this build gives
  `signed-only` back to every upload at once. Where `dual` is meant, run that revert's walk on the build before
  first. The readiness report of the build before does not show it: its `downChannel.admitted` is always
  `false` while the secret is unset.
- **The environment's gate, for the forward move only** (kept for now): a walk asking for `signed-only`
  is held unless the control plane's `WIRE_DOWN_CHANNEL` secret says exactly `signed-only`
  (`pnpm exec wrangler secret put WIRE_DOWN_CHANNEL`, from `apps/control-plane`, `--env <env>` outside
  prod). On this build a walk asking nothing, an upload and the way back never read it, so deleting it
  takes nothing back here: it only stops the next forward move. A control plane from before this build
  reads the same secret as the switch itself, and gives `signed-only` while it says so: **before rolling
  the control plane back, delete `WIRE_DOWN_CHANNEL` (or set it to `dual`), then roll back, then walk.**
- **The walk gives it, only while the gate holds** as each pass begins: the control plane's wire
  settings usable, both lists set, a standby key in each, and cutover counts over
  the window (the last week, or the hours `WIRE_CUTOVER_WINDOW_HOURS` names, below) that can be judged and
  show at least one signed call accepted. Counts that are sampled, cut short or unread hold it. A held
  pass gives every script `dual`, and its answer and its `walkWireAuth` row say why (`downChannel`,
  `downChannelHeld`).
- **Each script on its own lines.** Once the gate holds, a script that is not `signed-only` yet gets it
  only with no legacy acceptance, no `dual-mismatch`, no fault and no refusal outside the noise of a
  client that sent nothing (no envelope and no legacy credential), over the same window, in the lines it
  wrote at the version it runs. One that has any stays `dual`, and the pass names it with the counts
  (`signedOnlyHeld`); it holds no other script, and a later pass gives it once its window is clean. A
  script none of whose signed calls was accepted in the window is held too, one that wrote no line at all
  included: quiet counts are not clean ones, so one validating request in the window is what lets it go.
  Test and production write to one log store, and a version id belongs to one of them, so neither holds the other.
- **The window must say something about the script.** The version it runs has to have run for the whole
  window on that script: counted from the last serve that put it there (a promote, a release into an
  earlier major, or a named environment's serve, which may name a version pushed long before), or from its
  push for a version's own script. And no schedule the app declares may run less often than the window is
  long; a script whose stored manifest does not parse is held by name, since its schedules are not known. So after a rebuild round a day's window waits a
  day, and an app with a weekly job waits for a pass over the week, held by name meanwhile.
- **The window is read by the hour.** The log store estimates a long window's counts and answers an hour's
  exactly, so the gate reads each hour and adds them up; an hour still estimated is read in halves, and
  one estimated even at seven and a half minutes holds the flip.
- **The window** is the control plane's `WIRE_CUTOVER_WINDOW_HOURS`: a whole number of hours from 1 to
  168. Unset or empty is the week; anything else holds the flip (the pass names the setting) and the
  week is read meanwhile, so a mistake only makes the gate stricter. Set it as a secret on the control
  plane (`pnpm exec wrangler secret put WIRE_CUTOVER_WINDOW_HOURS`, from `apps/control-plane`, `--env <env>`
  outside prod); a variable set in the dashboard is dropped by the next deploy. The readiness report judges the counts, and each script's traffic, over the same
  window. A short window proves less: production uses 24 hours or the week; an hour is for test.
- **Each script on its own bundle.** A script gets `signed-only` only with the platform entry, an entry
  that verifies the stream marker, and a scope host that keeps nonces; any other is given `dual`, and
  the pass names it (`signedOnlyHeld`). The fix is a push on a current release.
- **Uploads follow the walk.** An upload gives `signed-only` only once the newest applied pass gave it,
  and never reads the counts itself, so a script that pass left `dual` stays `dual` through a push until
  the next pass; a script uploaded for the first time is given it. Once a script is `signed-only`, later
  passes and uploads keep giving it without judging its counts again: a refusal after the flip is the
  page of RFC §8, not a revert.
- **When.** The readiness report read on every page, with nothing fleet-wide left on it and every script
  it names either fixed or meant to stay `dual` for now, then: a walk asking for `signed-only` with its
  confirming pass, test first and production after the soak the rollout sets (#3373). Each pass of it
  asks again; one that asks nothing after the first admitted it carries on as it did.
- **The way back** is a walk asking for `dual`: `{ "apply": true, "downChannel": "dual" }`, pass after
  pass from the `next` each answers, until one says `revert.done` with `revert.failed` 0 over all the
  passes (`done` says only that the pass reached the end of the fleet; a script that failed is walked
  again, or looked at). Nothing holds it: not the gate, not the
  window, not settings it refuses. No deploy and no secret. Its record is written before it walks
  anything, so every upload from the first pass on gives `dual`, and each pass gives the scripts it
  reaches `dual`, keeping the values of their own they hold (`revert.returned` counts the scripts of the pass that
  are `dual` now, already or by it, and `revert.failed` those it could not give it). The signers kept sending the legacy headers, so a script given `dual` accepts the shared
  credential again at once, where it still holds it. A dry run of it writes nothing. Under lists the
  control plane refuses, it names each script as refused and writes nothing to it: fix the lists, or roll
  back. **If the walk route itself is broken**, delete `WIRE_DOWN_CHANNEL` (or set it to `dual`), then roll
  the control plane back to a build before the flip, then walk: that build gives `dual` at its next walk
  and upload once the secret no longer says `signed-only`, which ends in `dual`.
- **The signers' release gate** (RFC §7, `tools/wire-release-gate.mjs`): both signers' `cf:deploy` and
  `cf:deploy:test` run it before `wrangler deploy`, in the workflows and on a laptop alike. On every deploy
  it refuses a signer without its key (`WIRE_ROUTER_KEY`, `WIRE_PLATFORM_KEY`), and a build whose dry-run
  bundle lacks the signer (the read of that key and the `wire-sign` line), naming the mark it lacks. No
  secret says whether an environment holds `signed-only` deployments, so it reads the build every time.
  Cloudflare never returns a secret's value, so a key that will not import is not seen. To deploy a
  build that does not sign, take the flip back first.
  A rollback outside the deploy (`wrangler rollback`, the dashboard) is not gated.

## There is no off

Signing has no switch (K-66). A signer signs every call with its key; with no key, or one that will
not import, the control plane refuses every call it makes, and the router every request and call. **Deleting a key does not stop signing: it stops every call to
every app.** A signing fault is fixed forward: `pnpm wire-keys doctor --env <env>`, put the right key,
push that worker (`--only router` or `--only control-plane`) and deploy it. Each
`wire-sign-refused` line names the reason, never the value.

The old `WIRE_SIGN` secret on each signer is read by nothing on this release, but **keep it, set to
`on`, on both signers** until the release that removes the withdrawal switch (K-58 step 7) is past its
rollback window. A signer rolled back below this release reads its switch again: with the secret gone
it reads off, signs nothing, and every app holding values of its own refuses every call it makes. So
this release is the floor, or the secret stays. Only then delete it from the worker's directory with
`pnpm exec wrangler secret delete WIRE_SIGN` (`--env <env>` outside prod), and drop `WIRE_ROUTER_SIGN`
and `WIRE_PLATFORM_SIGN` from the env file.

A router or control plane run without its key, locally or self-hosted, refuses every call to every app:
there is no unsigned mode to fall back to.

## Checking a configured set

```sh
pnpm wire-keys doctor --env prod                       # secrets/platform.prod.env
pnpm wire-keys doctor --file <env file> --key-file ~/keys/new.key
```

It prints each issuer's listed kids and public keys, marks which one the signer uses, and names
the rotation phase: `steady` is the key in use and its standby. It exits 1 on any problem the store
tool's `doctor` refuses, refuses a list holding a value that looks like private material (an error:
`doctor` exits 1 and `rotate` refuses), and warns when a list has no standby. Paste a list's
entries only from the tool's own output (`generate`, `rotate`): it cannot recognise private
material in every encoding. A failure names the variable and the check, never a value. `doctor` reads the env file; it cannot see what is deployed.

## Rotation

`pnpm wire-keys rotate --issuer <router|platform> --env <env> [--key-file <staged>]` prints the
steps with the current one marked. They are the store's: generate, list the new key beside the two
already listed, wait, switch the signer, drop the old key. The standby stays listed throughout:
`--drop` refuses to print a list that would hold only the signer's key, with no standby beside it,
unless `--without-standby` is passed.

The wait is the one difference. A list reaches a deployment when the control plane uploads it again,
or when [the fleet walk](#the-fleet-walk) reaches it: run the walk after pushing a changed list, then
a confirming pass (`"confirm": true`) until every script it reads is `unchanged`, with no `held`,
`skipped` or `failed` left. A script that fails as `props-unread` takes an upload
([why](#the-fleet-walk)). **Before the signer switches to a new key, every script must be confirmed with a
list that has it**: no shared value stands beside the envelope, so a script without the key refuses every
call. Only after the switch drop the old key. Nothing yet reports from the deployments themselves which
lists they verify with: that is the readiness report (follow-on 4). Until it exists, a script is known
to carry a new list once an upload or an applied walk has recorded it since the list was pushed.

## A leaked private key, or a signer that cannot sign

The break-glass path (RFC §6), taken only by platform staff on call:

1. Switch the signer to the **standby** key at once: put the standby file's line in as the
   signer's private key, push that worker, deploy it. Every deployment already lists the standby,
   so nothing is refused.
2. Revoke the old private key at the secrets manager, and make sure no other copy of it survives.
3. Generate a new standby and list it, then drop the compromised public key
   (`pnpm wire-keys rotate --issuer <issuer> --drop <old kid>` prints the list without it; listing
   the new standby first is what lets `--drop` print it without `--without-standby`).
   Push and deploy the control plane.
4. Run [the fleet walk](#the-fleet-walk) at once, applied, until `next` is `null`, then a confirming
   pass (`"confirm": true, "apply": true`) over the whole fleet, until every script it reads is
   `unchanged`, with no `held`, `skipped` or `failed` left.
   It reaches the version scripts no push does. Release or re-push anything it holds, and upload again each
   script it fails as `props-unread` ([why](#the-fleet-walk)). Until then that script, like one the walk has not
   yet reached, still accepts the compromised key.

## What the tool does not do

The store tool's limits apply unchanged ([store-keys.md](./store-keys.md#what-the-tool-does-not-do)):
it never prints a private key anywhere but the one place `generate` was told to put it, never
writes inside a git work tree, never edits the env file, and never talks to Cloudflare.
