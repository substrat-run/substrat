---
status: building
layer: kernel
description: One-way trust between the platform and a deployed vertical. The router and the control plane sign what they send a vertical with Ed25519, a vertical holds public keys only, and a vertical's calls up to the control plane give way to its outbox. Envelope, verifier states, key management, the readiness gate and a rollout that breaks no live app. Primitives, the verifier in the platform's entry, inert until key lists are given, the signers, off until their flag is set, and the uploader, which gives a deployment key lists only where the rollout setting names it.
---

# RFC: wire signing

> **Target architecture — this RFC is a source of the target.** It is
> [target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency): the
> signed envelope, public keys only in an app, and the end of an app's calls up to the control
> plane. What this document says is built, or not built, was true on the day it merged; the current
> state is in [target-architecture.md](../target-architecture.md) and only there.

**Status:** building; its ten design questions are decided (§12) · **Decision:**
[K-58](../decisions/K-058-a-call-from-the-platform-to-a-vertical-carries-an-ed25519-envelope-and-a-deployed-vertical-holds-public-keys-only.md),
ratified 2026-11-23 · **Primitives:**
`packages/contracts/src/wire-signing.ts`, with shared vectors in
`packages/contracts/test/vectors/wire-envelope.json` · **Verifier:**
`packages/control-plane-api/platform-entry/wire-gate.ts`, in the platform's entry, inert until a
deployment is given key lists · **Signers:** the router (`apps/router/src/worker.ts`) and the
control plane (`packages/control-plane-api/src/platform-wire.ts`), each off until its `WIRE_SIGN`
flag is `on` · **Uploader:** `packages/control-plane-api/src/wire-upload.ts`, giving key lists only
to the deployments `WIRE_KEYS_ROLLOUT` names, and recording every upload's capability · **Fleet
walk:** `packages/control-plane-api/src/wire-walk.ts` and `wire-settings.ts`, `POST /wire-auth/walk`,
bringing every script's lists to what the control plane gives now, a person's act and a dry run by
default · **Nonce store:** `packages/kernel/src/wire-nonce.ts`, in each scope's own storage on both
adapters, reached by the entry through the host the vertical registered
(`packages/control-plane-api/platform-entry/nonce-store.ts`) · **Keys:** `pnpm wire-keys`, runbook `secrets/wire-keys.md` · **Precedent:**
[K-52](../decisions/K-052-the-scope-store-envelope-is-ed25519-per-audience-and-an-object-is-bound-to-its-name-by-its-id.md),
the scope-store envelope, whose scheme this reuses.

## Summary

**The problem.** Calls between the platform and a deployed vertical are authenticated with
shared secrets. A shared secret cannot tell callers apart, and rotating one is a change to every
holder at once.

**The target is one-way trust.**

1. **Down: the platform signs, the vertical verifies.** The router and the control plane put an
   Ed25519 envelope on every call they make to a vertical. A vertical holds public keys only. It
   can check a signature and cannot make one. The envelope names the deployment it is for, the
   request it rides on and, on a routed request, the tenant, scope and surface the router
   resolved.
2. **Up: the vertical asks by writing, and the platform pulls.** What a vertical needs from the
   control plane goes to its own outbox, the way provisioning and platform requests already flow
   (K-31). The few direct calls a vertical makes up to the control plane are replaced one by one.
3. **Then nothing a deployment holds is accepted by any platform worker,** save Q10's bounded
   exception while a never-rebuilt version is live, and the shared secrets are retired. The down-channel can be signed-only before that, but the shared
   credential stays injected until the up-channel is gone, so the up-channel work is on the
   critical path (§9).

**The envelope** is fifteen lines of UTF-8, signed with Ed25519 (§3): a protocol tag, the
issuer (`router` or `platform`), the kind (`route` or `call`), the key id, the target deployment,
the tenant and scope, the surface and vertical, the method, a digest of the path and query, a
digest of a call's body, the issue and expiry times, and a nonce. Key ids, key lists, the key
format and the key tooling are K-52's.

**The rollout breaks nothing that is live** (§9). Verifiers learn to accept a signature before
anything relies on one (`dual`). The signers then add signatures beside the legacy headers,
which stay. The control plane records which deployed versions can verify, and an environment's
down-channel becomes `signed-only` only when every live version can, the counters show no legacy
acceptance, mismatch, fault or refusal beyond expected client noise, and a human flips it. The shared credential is withdrawn only after the up-channel
is gone. Every step reverts on its own.

**Where it stands.** Step 0 (#2503) added this RFC, the K-58 draft and the primitives, with tests
and vectors. Step 1 (#2511) added the verifier to the platform's entry module, with all three states
and the counters, inert until an upload gives a deployment key lists. Step 2 lands in two pull
requests, along §10's follow-ons 2 and 3. The first (#2532) adds the signers: the router signs
routes and its peer invocations, the control plane signs its calls, each beside the legacy headers
and each off until its own `sign` flag is set, and the key tool gains the two issuers. The second
adds the uploader's half: both uploads give a deployment the two key lists, its own name and
`dual`, but only the deployments the control plane's `WIRE_KEYS_ROLLOUT` names (one vertical as a
canary, then the fleet), and every upload records what it gave. Until an environment sets the
rollout, no deployment is given lists, so an envelope a signer sends is carried and ignored, and a
deployment behaves exactly as before. §11 is step 0's scope.

**Decided questions** (§12): new key pairs, one per issuer, not the store keys; the verifier runs
in the platform's entry module; a deployment learns its state from an explicit per-environment
setting applied at upload; nonces live in the scope object's own storage; large bodies are
buffered, with no streaming endpoint in version 1; the lifetimes are 60 s by default, 120 s at
most, 30 s of skew; a route binds no body; the capability is the uploader's record; a dual-mode
disagreement is accepted and counted, and a non-zero count blocks the flip; a build that is never
rebuilt gets a per-deployment value for each of its legacy checks, as a bounded exception to G1.

---

## 1. The problem

Calls between the platform and a deployed vertical are authenticated today by comparing a
presented value with a copy (K-27, K-31). That model has two properties that do not change
however carefully it is operated:

- **It cannot tell callers apart.** A shared value proves possession, not identity, so a verifier
  cannot apply different rules to different callers.
- **It verifies with the same value it signs with,** so the power to verify cannot be handed out
  without the power to sign, and rotating it is a change to the whole fleet at once.

The cure is the one K-52 applied to scope stores: separate the power to sign from the power to
verify. A deployment that verifies with a public key holds nothing that signs.

## 2. Goals and non-goals

**Goals.**

- **G1.** A deployed vertical holds no credential that any platform worker accepts. It holds
  public keys. The one bounded exception is Q10's per-deployment value for a version never
  rebuilt, accepted only for that deployment's own up-calls, and only while that version is live.
- **G2.** A verifier knows who signed (the router or the control plane), and refuses an envelope
  meant for another deployment, for another request, or outside its time.
- **G3.** No live app breaks at any step. Every step can be reverted, and each environment moves
  on its own.
- **G4.** The cutover is decided on evidence: counters show that legacy acceptance has reached
  zero before anything refuses it.
- **G5.** One scheme. The key format, the key id, the key lists, the key tool and the rotation
  runbook are K-52's, not a second set.

**Non-goals.**

- Authenticating end users. Sign-in, sessions and bearer tokens are unchanged.
- Authorization inside a vertical. Permission checks are unchanged.
- Confidentiality. The envelope gives integrity and origin; transport is unchanged.
- Changing which network paths reach a deployment.
- Signing by anything but the platform's own router and control plane. No vertical signs.
- The scope-store envelope (K-52), which is unchanged.

## 3. The envelope

### 3.1 Fields

| # | Field | Meaning | `route` | `call` |
|---|---|---|---|---|
| 1 | tag | `substrat-wire/1`, the protocol and its version | always | always |
| 2 | `iss` | who signed: `router` or `platform`, so which key list verifies | `router` | `router` or `platform` |
| 3 | `kind` | `route`: an end user's request the router resolved. `call`: a call to an internal endpoint | | |
| 4 | `kid` | the signing key's id, as K-52 defines it | always | always |
| 5 | `aud` | the target deployment: the name the request is dispatched to, compared as an opaque string | always | always |
| 6 | tenant | a ULID | required | with the scope, or neither |
| 7 | scope | a ULID | required | with the tenant, or neither |
| 8 | surface | the surface the router resolved | required | never |
| 9 | vertical | the vertical slug | optional | optional from the router, never from the platform |
| 10 | method | upper case | always | always |
| 11 | target digest | SHA-256 hex of the request's pathname and search | always | always |
| 12 | body digest | SHA-256 hex of the exact body bytes | never | always (an empty body has a digest too) |
| 13 | `iat` | issue time, Unix seconds | always | always |
| 14 | `exp` | expiry, Unix seconds | always | always |
| 15 | nonce | 16 random bytes | always | always |

The (`iss`, `kind`) pairs are a closed table: (`router`, `route`), (`router`, `call`) and
(`platform`, `call`). The control plane never asserts a routed request, and a route never claims
to bind a body it does not carry. The router signs a `call` for the internal calls it makes
itself, such as a peer invocation, so those leave the shared secret too.

The store envelope names its signer's role `aud`. Here `aud` is the target, as in a JWT, and the
signer's role is `iss`.

### 3.2 Canonical bytes

The signed message is exactly these bytes. A verifier in another language rebuilds them from the
fields and checks the signature. The vectors cover a route, a scoped call, an unscoped call with
an empty body, and a call the router makes. Negative vectors beside them name the reason each must
be refused for (a tampered line, S + L, another audience, an expired or not-yet-valid envelope, a
key of the other issuer, an over-long lifetime, an aliased kid or nonce, a byte-order mark, CRLF,
a trailing line feed, a lone surrogate, a store envelope, an inadmissible pair), and key lists a
loader must refuse (a small-order point, an alias, a key listed for both issuers, a duplicate).

- UTF-8, no byte-order mark. Fifteen lines joined by a line feed (0x0A), with no trailing line
  feed. Nothing else separates fields, and no field contains a line feed.
- An absent field is an empty line. A present field is never empty. The closed table decides
  which fields are present, so there is one encoding of any envelope.
- `aud`, surface and vertical are opaque text: 1 to 255 UTF-16 code units, no C0 control
  character and no DEL, well-formed Unicode. They are compared as exact strings, with no
  normalization.
- Tenant and scope are 26-character Crockford ULIDs in upper case, the grammar the router asserts
  today.
- The method is an HTTP method token (RFC 9110 `tchar`, so `M-SEARCH` too) of 1 to 32
  characters (the longest registered method, `UPDATEREDIRECTREF`, has 17; the bound only keeps an
  unregistered token from making the line unbounded), with its letters upper-cased. Both ends are to read the method and target
  through the same helper, `wireRequestBinding`, which upper-cases what the request says. The
  primitives take both as strings, so the wiring is what holds each end to the helper.
- The target is the request URL's `pathname` followed by its `search`, as the WHATWG URL API
  serializes them. The fragment never travels, and an empty `?` reads as no query on both ends.
  The envelope carries its digest, not the text, so the header stays a fixed size whatever the
  URL.
- Digests are lowercase hex SHA-256 over the exact bytes. For a string that is its UTF-8, the
  same digest K-52 takes of a store call's body.
- Times are decimal Unix seconds: no sign, no leading zero, at most 15 digits.
- The key id is K-52's: base64url of the first 8 bytes of SHA-256 over the raw 32-byte public
  key, 11 characters. The nonce is 16 bytes, 22 characters. Both are canonical base64url: no
  padding, and unused trailing bits zero, so no second spelling exists.
- The signature is pure Ed25519 (RFC 8032) over those bytes, base64url, 64 bytes.

The tag is domain separation. A store envelope starts with `1` and has nine lines, so no message
signed under one protocol parses as the other, whatever key signed it. Any later protocol signed
with an Ed25519 key of the platform starts with a tag of its own.

### 3.3 Where it travels

Two request headers, beside whatever the request already carries:

- `x-substrat-wire-envelope`: base64url of the canonical bytes.
- `x-substrat-wire-signature`: the signature.

Together, names included, they are 430 to 520 bytes in the vectors. Both sit under the prefix the router already strips from
every inbound request, so a client cannot supply one that reaches a vertical, and one it supplied
would not verify anyway. **The legacy headers stay beside them for the whole migration.** Only
the last step (§9, step 7) stops sending them.

### 3.4 The checks, in order, and the one refusal

`verifyWireEnvelope` makes every check in one fixed order. Before any of them it requires a key
set that `wireVerificationKeys` built, which refuses a key listed for both issuers, and a call
expectation that states its replay policy (§4). Anything else is the deployment's fault, not the
caller's, so it throws, and no refusal counter hears it. The key set is marked by the module
instance, so it must be built by the same copy of the package that verifies: the entry (Q2) holds
both.

1. both headers present;
2. the header decodes as base64url to UTF-8, decoded strictly (a byte-order mark is kept, so it
   fails the tag), and the text parses as exactly what the encoder emits. A header spelled with
   its unused trailing bits set decodes to the same bytes, and the signature covers the bytes, not
   the spelling;
3. the issuer, then the kind, are the ones this endpoint accepts (`wireEndpoint`: the internal
   surface takes calls, and the path is read in every form the vertical's router could decode it,
   so any reading under `/internal` makes it a call);
4. the key id is in the issuer's list;
5. the signature verifies;
6. then, all over signed bytes: the audience is this deployment; the lifetime is positive and at
   most the maximum; the clock is inside `[iat - skew, exp + skew]`; the method and target are
   this request's; a call's body is this body; a tenant or scope the endpoint pins is the one
   named;
7. last, and only on a call whose replay policy is a nonce cache, the nonce is unspent: the claim
   must answer exactly `true` (§4).

**Every failure the caller caused returns the same value**, `WIRE_REFUSED`, and an endpoint
answers every refusal with the same status and body. The reason goes to an `onRefusal` callback
for counters only (a throw or a rejection from it is ignored), and never into a response or a log
line a caller can read. Nothing secret is compared in the verifier, so the time a refusal takes
reveals nothing secret. The single answer stops a caller from learning which check failed.

**A throw is answered as the platform's own failure, never through the legacy path**, with the one
exception for a failing nonce store in `dual` below. The entry
answers a verifier throw (a misbuilt key set, a missing replay policy, a cache that fails or does
not answer in time) with a 5xx whose body is fixed and identical for every throw: it never
carries the error's text, a cache error's included. The error's detail goes only to the platform's
own telemetry, never into the response, and the throw is counted as its own outcome (§8). Apart
from that exception it never falls back to the legacy path, in
`dual` or otherwise, so a missing cache is an error the counters show, not a hole the flip later
turns into an outage.

One case is refined, not reversed: **a fault that is a fact about the version or its settings,
not a failure of the request.** There are two. A version may have **no nonce store at all**: the
store lives in the scope object (Q4), which is the vertical's own code, so a version built before it
has none, and the re-upload of step 3 gives it the verifier without one; an app that registers no
host to keep one has none on any release (the auth server, which has no scope host, registers its issuer
object). And a deployment's **key
lists may not load** (a malformed key, a key listed for both issuers): step 2 injects the same lists
into every deployment of an environment, so a bad value there would otherwise answer every request
of every deployment with the 5xx. In `dual` either is counted, as `no-nonce-store` or `keys`, and the
request is handed on as it came, so `dual` still refuses nothing new: a valid legacy credential is
served as today, and anything else meets the vertical's own checks. The count blocks the flip. In
`signed-only` either is the fixed 5xx.

**Refined for step 7 (row 11).** A missing nonce store with no valid legacy credential beside it is
handed on as a proven call is, not as it came: the envelope passed every check but the claim, so the
vertical is handed the identity it proved and the script's own value, and the fault is still counted.
A script holding values of its own (the withdrawal) has nothing else to be reached on, and a record
can say a bundle keeps nonces when its host is never registered (an app with no kernel scope host
that registers no store of its own, as the auth server did not until it was given one), so without this it refused every state-changing platform call. It admits
nothing `dual` did not: a valid shared value with no envelope is served with no nonce spent either.

**A store that exists and throws, or does not answer within five seconds**, is the 5xx in `signed-only`,
and in `dual` for a call with no valid legacy credential beside it. In `dual` with one, the fault is
counted as `nonce-store` and the request is served on the legacy credential, as it came. This amends
the rule as first written, which answered the 5xx in every state. A scope object that is only now
starting can take longer than that, so that rule made `dual` refuse calls it served before
signing existed. Serving admits nothing new: the same credential with no envelope at all is served in
`dual`, so an attacker who could make the store fail gains nothing by it. The claims of an envelope
whose nonce was not spent are never handed to the vertical, and the count still blocks the flip. The
control plane also resends such a call once where it is answered (#4356). The wait was one second until
production showed a scope object busy with its own work (the drain after a paused store resumed, a
connector pass writing into it) miss it twice in a row, resend included; it is five seconds, which only
the platform's own state-changing calls ever wait. The store (§10, follow-on 5) reaches a version only when it is
rebuilt on a vertical-host and adapter that carry it, so a version built before counts that fault on
every call that keeps nonces (§4), and §7's gate on `signed-only` names the store as a standing
blocker until a record can say which versions carry it.

### 3.5 Time

An envelope lives 60 seconds by default and at most 120 (`exp - iat`). A verifier allows 30
seconds of clock skew on either side. `now` is when the request arrived, not when its body
finished reading. A clock that is not a number fails both comparisons rather than passing them.

### 3.6 Bodies

A `call` binds its exact body, so the verifier reads the whole body before it acts on any of it.
Web Crypto has no streaming digest, so this means buffering. It reads it only when the body is the
next check (a `WireBodyReader`), after the signature, the audience, the time, the method and the
target have passed: a call with no envelope, or one refused before that, is never buffered. Every internal endpoint reads
a whole JSON body anyway but one, and a scope too large for one call already moves in pages (#2450). The one is
`/internal/connector-attachment-stream` (#2498), whose body is sent as it is read so that neither end holds all of it.
Binding it would mean holding it, so its envelope binds the call rather than the bytes (Q5). Its body line
carries a **stream marker**, `substrat-wire-stream/1:<length>:<sha256>`, in place of a digest: the length the
body is sent at, and the SHA-256 of the metadata header that describes it (`x-substrat-attachment-meta`). Only a
platform envelope may carry one, and only to a route contracts lists as streamed (`WIRE_STREAM_CALLS`); a marker
anywhere else is malformed, and a digest where a marker belongs is refused as `body`. The entry holds the marker
to the request's `content-length`, which the runtime holds the bytes to, and to that header, never reads the
body, and hands the header on beside the identity it proved. The call keeps its nonce in the scope the header
names, which is also the scope the envelope names. What the marker cannot bind, the bytes, the control plane
checks once they have landed: it hashes the body as it sends it, and when the stored attachment's SHA-256 is not
that digest it asks the deployment to remove it (`POST /internal/connector-attachment-discard`), writes a
`wire-sign` line with outcome `mismatch`, records an ops failure, and fails the upload. A deployment uploaded
before that route cannot remove it, and the failure says so. An entry that parses markers carries the marker's
tag, so the uploader records it (`streamMarker` on the capability record) and `signed-only` is blocked by every
script whose entry does not. Before this answer the call went unsigned, counted `skipped`, and was on the flip
gate's list (§7, follow-on 4) as a route left unsigned by design. The streamed read the other way,
`GET /internal/connector-attachment/:id` (#2514), needs no such exception: it is a GET with an empty
request body, so it is signed and bound whole like any call, and the bytes it streams are the response,
which no version of the envelope binds. It is not on the flip gate's list, and stays off it only while
the request stays a bodiless GET. An
empty body is the empty string or zero bytes. A body that is absent or `null` (a body read that
failed) is refused, never digested as empty. A `route` binds no body: the router does not buffer
an end user's upload, and a route's authority is the identity the router resolved, not the
payload (Q7).

## 4. Replay

- **Routes keep no nonce memory.** A route envelope is bound to one deployment, one method and
  one target. With the 120-second maximum lifetime and 30 seconds of skew on each side, a verifier
  accepts one for up to 180 seconds, and that window is the replay risk accepted. Replaying one
  repeats the same request to the same deployment inside it, which HTTP retries already do, and
  the router's own bounded retry (K-29) does deliberately.
- **Every call states its replay policy, and none is defaulted.** A call's expectation carries
  `replay`: `'none'` (no nonce memory, for a read or an idempotent call) or a `WireNonceCache`
  (for a call that changes state). An expectation without one is the deployment's fault: the
  verifier throws before it reads anything, so a wiring that forgets the cache fails closed
  instead of accepting replays.
- **With a cache**, the verifier claims the nonce only after every other check has passed, so an
  envelope refused for anything else never spends an entry. `claim(nonce, until)` must answer
  exactly `true` for a nonce it had not seen; any other answer refuses. It may forget the nonce
  after `until`, which is `exp + skew`, and a claim made after `until` by its own clock answers
  `false`. The verifier also reads the deployment's clock again (`clockSeconds`, the same clock
  `nowSeconds` came from, required with a cache and checked up front) just before it claims, after
  the body is read, and refuses a claim that would come after `until` without asking: otherwise a
  replay that arrived inside the window with a slow body could be claimed after the cache had
  rightly forgotten the first use. That refusal is counted as `claim-after-until`, not `replay`,
  so a slow body is not read as an attack. A cache that cannot answer throws, and the call fails as the platform's
  own fault, never as acceptance. The entry bounds each claim in time (a second is proposed) and
  treats a timeout as that throw, so a claim that never settles cannot hang the request. In `dual` a
  valid legacy credential beside the envelope still serves the request (§3.4); the envelope is not accepted.
- **A call that keeps nonces pins its scope.** A cache lives in one scope's object, so the
  endpoint pins the `scopeId` it claims through, and the verifier throws on a cache with no pinned
  scope, absent or `null` alike. That also refuses the unscoped call with a cache that the last
  bullet rules out.
- **Where the cache lives.** In the scope's own Durable Object (Q4): the object is the one place
  that serializes the scope's writes, so a claim there is atomic with no further machinery. The
  entry module (Q2) verifies everything else in the worker, then makes the claim through the same
  scope stub the request is about to use, as one call on the object before the operation runs.
  The cache interface is the seam, so the verifier never holds a binding. The scope object is the
  vertical's own class under a binding of its choosing, so the entry reaches it through the scope
  host the vertical registers with `mountPlatformSurface` (the one the supplied sweeper runs, #1902):
  that host's `claimWireNonceLocal`, which both adapters implement over the same kernel claim.
- **A signer mints a fresh envelope for every attempt.** A retry that resends the same headers
  carries a spent nonce and is refused as `replay`, which would read as noise in `dual` and fail
  outright in `signed-only`. So the router's bounded retry and every platform retry re-sign.
- **A call that names no scope** has no scope object to hold a cache. It keeps no nonce only if its
  endpoint changes nothing and is on the table below; a call that changes state names the scope its
  nonce is spent in, or it is its deployment's fault. Version 1 has no place for an unscoped write
  that is merely idempotent: its signer names a scope, or it waits for a store that needs none.
- **The policy is the endpoint's, in a table, and never inferred** (`wireReplayOf`): a call with a
  safe method (`GET`, `HEAD`, `OPTIONS`), or to one of the endpoints `WIRE_REPLAY_FREE_CALLS` lists
  as taking a body and changing nothing, keeps no nonce. Step 1 lists `/internal/query`,
  `/internal/redrain-count`, `/internal/lifecycle-flow`, `/internal/operation-series` and
  `/internal/connector-grants`, each by the exact path the platform calls. Every other call keeps
  nonces, a new endpoint included, whatever its envelope names: one that names no scope has no store
  to spend a nonce in, and is its deployment's fault (§3.4), never `'none'`. So a signer that leaves
  the scope off a call that changes state fails closed rather than losing its replay protection.
  An unscoped call that keeps nonces is counted as `unscoped`, and a version with no store as
  `no-nonce-store`, so the two are told apart.
- **A retry is a new envelope, never the same request.** The verifier does not treat a resent
  request as a retry of an accepted one: the request id is not signed, so it could not tell a retry
  from a replay. Each attempt a signer makes is signed afresh, with a fresh nonce (§10, follow-on 2).
  A claim that is recorded when the call's effect then fails leaves the nonce spent and nothing
  done; the signer's retry carries a new nonce and is accepted.
- **The store is store-local, and its window is short.** Its tables describe calls a store accepted,
  not the scope's data: no dump, export, fork or snapshot carries them, no load takes them from a
  dump, and writing them advances no write revision a carry fences on (a carried copy is another
  deployment, whose audience check already refuses an envelope meant for this one). So nonces
  recorded before a delete, wipe, restore or load of the scope, or after the bookmark a rewind
  returns it to, are gone for the rest of their window, which is why the window is short: an
  envelope lives at most 120 seconds. A claim the store's own clock places after `until`, in the
  last second the verifier still allows, answers `false` and is counted as `replay`.

The entry's seam (step 1) is filled by the store (follow-on 5): a call that keeps nonces and names
a scope claims its nonce in that scope, bounded at five seconds. The seam is reached only when the
nonce is claimed, which is the verifier's last check: after the signature, the body and the scope
pin, so only for the scope the verified envelope names, and never for an envelope refused for
anything else. With the seam empty, or a seam that answers it has no store for that scope (a bundle
that registers no host, or a host from before the store), such a call meets §3.4's statically
absent store: counted, and in `dual` handed on as it came beside a valid legacy credential, as a
proven call beside none (§3.4, refined for step 7). One that names no scope is the same, counted as
`unscoped`.
Except a claim that would come too late: with the seam set, the verifier is handed a store, so it
reads its claim clock before the seam is asked, and a call whose body finishes after `until` is
refused as `claim-after-until` (a `reason`: served by a valid legacy credential in `dual`, the 401
in `signed-only`), never counted as `no-nonce-store`. With the seam empty that check never runs.
Only a store that exists and throws (reaching it included), or does not answer within the second, is
the store's failure: counted and served by a valid legacy credential in `dual`, the 5xx otherwise (§3.4).

## 5. Verifier states

Each environment has one setting with three values. It governs the **down-channel**: what a
deployment accepts on a call from the router or the control plane. Every deployment in the
environment applies it, and each environment moves on its own.

| State | On a call down, a deployment accepts | It is given at upload | The signers send |
|---|---|---|---|
| `legacy-only` | the legacy secret, as today | the legacy secret | legacy headers, and signatures once signing is on |
| `dual` | a valid signature **or** the legacy secret | the public key lists, its own name, the legacy secret | both |
| `signed-only` | a valid signature only | the public key lists, its own name, the state, and **still** the legacy secret, for the up-channel | both, until step 7 |

**The shared credential is not withdrawn by `signed-only`.** It stays injected until the
up-channel is gone, because the up-channel still uses it. That is why step 6 is on the critical
path and must not be deprioritised: `signed-only` closes the down-channel, and only step 7, after
step 6, withdraws the credential.

- **`dual` accepts everything `legacy-only` accepts.** A call is accepted when **either** the
  envelope **or** the legacy credential is valid. A signature that fails, beside a legacy
  credential that matches, is accepted through the legacy path and counted as
  `refused:<reason>, legacy-accepted`, the signal the cutover waits on. When both are valid but
  disagree (the router's legacy headers name a different tenant, scope or surface from the
  envelope), the request is **not** refused: it is answered through the legacy headers, as today,
  counted as `dual-mismatch` and surfaced (Q9). A non-zero count is a router defect, and it blocks
  the move to `signed-only` (§7). Only in `signed-only`, where the envelope alone decides admission,
  can a disagreement refuse anything; there the envelope's identity is served, and the disagreement
  is still counted as `dual-mismatch`, so the router-defect signal outlives the flip. When neither credential proves a request, `dual` hands it on
  untouched and the vertical's own checks answer it as they do today, so `dual` refuses nothing
  new; the envelope's refusal is counted all the same.
- **One identity per request, the same at the entry and in the vertical.** The entry passes
  exactly one routed identity (tenant, scope, surface) downstream, and a version built with the
  verifier reads that one (Q2), never a second source:
  - in `legacy-only` and `dual`, the legacy headers' identity whenever the legacy credential is
    valid, a `dual-mismatch` included, so a request is served exactly as today until the flip;
  - in `dual`, the envelope's identity only when the envelope alone admitted the request (its
    legacy credential missing or invalid, which with both still sent is itself a defect the
    counters show);
  - from `signed-only` on, the verified envelope's identity, and the legacy headers are not read
    for it.

  Whenever the envelope alone admits a request, the vertical sees exactly one identity, the
  envelope's, and no other header under the router's `x-substrat-` prefix that the envelope did
  not sign, in any case and however often it was sent, save the five below.

  **The informational headers are listed as carrying no authority, decided by name in step 2.**
  The router adds two headers no envelope signs: the field-coverage sample
  (`x-substrat-field-coverage`, the dispatch id that arms the per-response field walk) on a route,
  and a peer call's parent request id (`x-substrat-parent-request-id`, which links a peer
  invocation's line to the request that made it) on a call. Contracts' `WIRE_UNSIGNED_HEADERS`
  names exactly these two, each with the kind of request it rides on. When the envelope alone
  admits a request, the entry hands each on, on its own kind of request only, when its value is
  exactly one ULID, the check its own reader applies, and drops it otherwise; every other unsigned
  `x-substrat-*` header is still dropped. The reasons, by name: each was already a claim its reader
  treats as one. A field-coverage report counts only when the router's own line for the request
  names its dispatch id beside the tenant and vertical the router resolved, and a parent request id
  only relates two lines and decides nothing. Signing them instead would take a sixteenth line, a
  new envelope version (`substrat-wire/2`) that every verifier would have to learn; that stays an
  option for later, should either header ever come to carry authority. With them listed, field
  coverage keeps arming and a peer-call line keeps its `parentInvocationId` from the flip on, which
  is what §7's gate on `signed-only` asks of this step.

  **The router's client geo is listed the same way (#3708).** The router asserts the client's
  coarse geo on a route as `x-substrat-geo-country`, `x-substrat-geo-region` and
  `x-substrat-geo-continent`, codes it reads off the edge (`routed-geo.ts` in contracts). No
  envelope signs them, so contracts' `WIRE_UNSIGNED_HEADERS` lists them too, on a route only, and
  the entry hands each on only when its value is a code exactly as the router writes it (the
  normaliser `routedGeo` gives it back unchanged; a region only as its own country's), and drops
  it otherwise. The reason, by name: the geo is the edge's estimate of a network address, which a
  client moves with a VPN, so it never says more than a client could have chosen, and its reader
  (`readRoutedGeo` in vertical-host) documents it as carrying no authority. Signing it instead would
  take a third envelope version, since every deployed verifier already reads version 2's lines.
  With it listed, a vertical keeps its geo from the flip on.

  A version built against an older vertical-host still reads the router's legacy headers for that
  identity at steps 5 and 6, which is safe only because the router still sends both and
  `dual-mismatch` was zero at the flip; after step 7 such a version needs Q10's values or blocks
  the withdrawal.
- **The state is injected at upload, with two derived safeties.** A deployment with no key lists is
  `legacy-only` whatever the setting says, so a new verifier under an old control plane, which
  injects no keys, behaves exactly as today. A deployment with key lists and a missing or unknown
  state reads it as `dual`. A wrong value fails toward today's behaviour: a deployment told `dual`
  when it should be `signed-only` accepts either a valid signature or a valid legacy credential on
  the down-channel, as every deployment does now. The settings are plain configuration, named in
  `@substrat-run/contracts/wire-signing` with the rule that reads them (`wireStateOf`):
  `SUBSTRAT_WIRE_ROUTER_KEYS`, `SUBSTRAT_WIRE_PLATFORM_KEYS`, `SUBSTRAT_WIRE_AUDIENCE` (the
  deployment's own name) and `SUBSTRAT_WIRE_STATE`.
- **The signers have two flags per environment:** `sign` (add envelopes) and `legacy` (keep
  sending the legacy headers). Both are the signers' own configuration, so changing either is a
  deploy of that signer. `sign` is each signer's `WIRE_SIGN` setting, read through contracts'
  `wireSigningOn`: exactly `on` signs, and anything else, unset included, is off. `legacy` has no
  setting yet: until step 7 the legacy headers are always sent. Signing, once on, stays on: the
  signers' release gate (§7) refuses `sign` off, and a signer build that would not sign, while any
  environment is `signed-only`. Legacy goes off only at step 7.
- **Reverts unwind in reverse order, and each state has its own.**
  - From `dual`, or before any flip: turn `sign` off, or revert the verifier package. Nothing
    relies on a signature yet. Turning `sign` off is deploying an explicit value other than `on`,
    since the secrets tool skips a blank and deletes nothing (`secrets/wire-keys.md`).
  - From `signed-only` (steps 5 and 6): set the environment back to `dual` and walk the fleet, or
    re-upload one deployment. The signers kept sending the legacy headers, and the deployment
    still holds the credential, so a reverted deployment accepts the legacy path again at once.
    A signer that cannot sign in a `signed-only` environment is an outage that pages, and is fixed
    at the signer (its standby key, §6), not by flipping the fleet.
  - After step 7: there is no legacy path left. The revert of step 7 is injecting the credential
    again and turning `legacy` back on, a walk of its own. A signer fault is met by the standby
    key (§6), which every deployment already lists.

## 6. Key management

- **Two key pairs per environment**: the router's (`iss` `router`) and the control plane's
  (`iss` `platform`). Each private key lives only on the worker that signs with it, as a secret.
  The form is K-52's 48-byte PKCS8 v1 Ed25519, judged by the same function
  (`scopeStoreSignerPublicKey`), so the key tool and both signers accept and refuse the same
  values.
- **Public key lists**, one per issuer, comma-separated raw keys in canonical base64url (K-52's
  form, parsed by the same `parseScopeStorePublicKeys`). The uploader injects them into every
  vertical script as plain configuration (they are not secret), with the script's own dispatch
  name for the audience check. Plain configuration is rewritten on every upload rather than kept
  from the previous one, which is what lets a re-upload carry a new list.
- **A key listed for both issuers is refused** when the lists are loaded, so the router's key can
  never sign as the platform. `wireVerificationKeys` is the only way to build a key set the
  verifier accepts.
- **The tool is K-52's.** `pnpm wire-keys` (`tools/wire-keys.mts`) is `tools/store-keys.mts` over
  the two issuers: the same functions, judgements and refusals, with `--issuer router|platform` in
  place of `--audience`. `generate` writes a private key only outside any work tree, `doctor` checks
  a configured set (and warns when a list holds no standby beside the key in use), and `rotate`
  prints the steps, the break-glass order included; its `--drop` refuses to print a list that would
  leave the key in use with no standby beside it, unless `--without-standby` is passed. The private keys are `WIRE_ROUTER_KEY` on the
  router and `WIRE_PLATFORM_KEY` on the control plane; the lists, `WIRE_ROUTER_PUBLIC_KEYS` and
  `WIRE_PLATFORM_PUBLIC_KEYS`, are held by the control plane, which uploads deployments. Secrets are
  pushed with `scripts/secrets.mjs`, as today, and `pnpm lint:secrets-coverage` holds the manifest,
  the env templates and `secrets/README.md` to the inventory. Runbook: `secrets/wire-keys.md`.
- **Rotation** is the store runbook's (`secrets/store-keys.md`): list the new public key, wait
  until every live deployment carries it (the readiness report, §7), switch the signer, drop the
  old key, and wait again.
- **A standby key per issuer is listed ahead of need.** Each issuer's list carries, beside the
  key in use, a standby public key whose private half is held offline. It is in every deployment's
  list before the environment may go `signed-only` (§7), so switching to it refuses nothing.
- **A compromised key, or a signer that cannot sign, takes the break-glass path.** Switch the
  signer to the standby key, which every deployment already lists, then walk the fleet to drop the
  compromised key and list a new standby. Dropping the compromised key does not wait for §7's
  gate, which the break-glass path overrides. Only platform staff on call may take it, as a
  person's action recorded in the admin log with the reason, never automation's. No refusals
  follow and no legacy path is needed, so the path works after step 7 as well as before. A
  deployment the walk has not reached yet keeps accepting the compromised key until it is
  reached; the walk runs at once, as the store runbook's does.
- **The audience needs the deployment's own name.** The uploader already knows it, since it
  uploads to it, and injects it beside the lists. A deployment with no name configured refuses
  every envelope on the audience check, so a missing value fails closed.

## 7. The capability and the gate

- **Each version records `wireAuth` at upload**: the envelope version its verifier understands
  and the key lists it was given. The uploader writes it from what it built and injected. The
  vertical never declares it, because a claim the vertical makes about itself proves nothing.
  Built in follow-on 3 as one record per deployment, the script an upload went to, replaced by each
  upload of it (`vertical_wire_auth` in the directory, `HostAdmin.recordWireAuth` and
  `listWireAuth`): whether the bundle carries the platform's entry (envelope `1`, or none and the
  entry's own reason for leaving it off), the state, the audience, each list's key ids, and, when it
  gave nothing, why: no rollout, not in the rollout, a rollout setting it could not read, or lists
  it refused. A version's records go with its vertical. Follow-on 4 bounds the read before any
  reader exists: `listWireAuth` is one page (`limit` required, at most `LIST_PAGE_MAX`) and names its
  reach, one tenant's verticals (`{ tenantId }`, the verticals it owns now) or the whole fleet
  (`{ fleet: true }`), with no default; anything else is `validation_failed`
  (`assertWireAuthFilter`), judged before the call into the directory's object. A record is written
  only beside its vertical's registration: one for a slug the registry does not hold is refused
  (`not_found`), so a slug's later registrant never reads a record of an upload made before it held
  the slug.
- **A readiness report per environment** lists every live version: the serving version of every
  install, every preview, and every version a scope is bound to (an archived or reaped scope is none
  of these). The fleet walk reaches the same scripts. For each it shows whether it
  verifies, which key lists it carries (the standby keys included), which state it is in, and
  which up-calls its bundle can make. A version the uploader sent without the platform's entry
  module (the entry's own skip rules leave some older bundles unwrapped) cannot verify, and
  neither can one whose default export has no `fetch` (a class entrypoint, which carries the entry
  but is handed back ungated, Q2). The report counts each as not ready, by name.
- **The gates.**
  - The control plane refuses to give a script `signed-only` unless the standby keys are listed
    everywhere, nothing in the report holds that script, the cutover criterion holds for it (§8: no
    legacy acceptance, no `dual-mismatch`, no `fault`, and no `refused:*`, read on `reason` whatever the
    `outcome`, outside expected noise from clients that send nothing), and the informational
    headers (§5) reach a request admitted on
    its envelope alone, signed or listed, in the router and in every live version's entry. A script
    held stays `dual` and is named, and the rest flip without it. An environment is `signed-only` once
    every live version is.
  - It refuses to drop a public key unless every live version carries its replacement, except on
    the break-glass path (§6).
  - It refuses to stop injecting the shared credentials unless every live version is ready for
    their withdrawal, by two tests, both of which must hold:
    - **its up-calls:** step 6 is complete for it, so it no longer makes an up-call with the
      platform credential;
    - **its legacy down-checks:** it runs no legacy check of its own on the down-channel, or every
      one it runs is satisfied by the entry with a value unique to that deployment (Q10). A
      version built against a vertical-host older than the verifier still checks a routed request
      and a platform call the old way, and with the credentials withdrawn, and the router no
      longer sending the legacy headers, those checks would refuse everything it serves. It passes
      only if the entry synthesises a per-deployment value for **both** checks, or it blocks the
      withdrawal by name.
  - Each flip is a person's action, recorded in the admin log, and never automation's.
- **The signers' release gate.** The control plane does not deploy the router or itself, so it
  cannot refuse a signer deploy. The gate lives in each signer's own deploy workflow, owned by
  whoever deploys it: before it deploys, it reads every environment's state and refuses `sign`
  off, or a build that would not sign, while any of them is `signed-only`. A rollback made outside
  that workflow is not gated: it is §8's page, and is fixed by rolling forward.
- **Versions that block a gate are named, with a notice and a date,** and each kind has its own
  outcome there. Their authors get the notice and the date by which to push again.
  - A version uploaded **without the entry**, or whose default export has **no `fetch`**, cannot
    verify and cannot take a per-deployment value, since both need the entry's gate. It blocks
    `signed-only` until it is pushed again, or it is retired at its date (step 1 builds no
    verifier-only wrapper, Q2).
  - A version **never rebuilt** blocks the withdrawal of the credentials (step 7) until it is
    moved to a per-deployment value for both legacy checks and its up-calls (Q10), or it is
    retired at its date.
  - Until its outcome is decided, such a version is a named exception to G3, not a silent break.

## 8. Observability

- **Every verification is counted** by environment, issuer, kind and outcome: `signed-accepted`,
  `legacy-accepted`, `refused:<reason>` (one per reason in `WIRE_REFUSAL_REASONS`),
  `dual-mismatch`, and `fault` (a verifier throw, §3.4, named by kind: `keys`, `no-nonce-store`,
  `nonce-store`, `verifier`, `unscoped`; the list only grows, and a reader counts a kind it does not
  know as a fault all the same). On the line, `outcome` says how the request was served and `reason`
  why its envelope was refused, and a counter reads each on its own: `refused:<reason>` counts every
  line whose `reason` is set, whatever its `outcome`. In `dual` an envelope refused beside a valid
  legacy credential is served by that credential and written `legacy-accepted` with its `reason`
  (§5), so `outcome: 'refused'`, which only a request neither credential proved carries, counts
  only some of the refusals. The count is one line per judged request, `{ substrat: 'wire', … }`
  (contracts' `WireVerificationLine`), written by the platform's entry beside the invocation line
  (#1893) and sharing its request id, so it can be read per deployment and per tenant as well as in
  total. A line of its own rather than a field on the invocation line: the verifier runs outside
  the stamp, so the invocation line's grammar and the code that writes it are unchanged, and a call
  to the internal surface, a refusal and a fault, which write no invocation line, are counted too.
  It names outcomes, ids and the legacy credential's state (`valid`, `invalid`, `absent`), never a
  header, a credential, a body or an error's text, and none is written in `legacy-only`. No
  observability reader returns it: the one function every reader takes its log events through
  (`telemetryPage` in control-plane-api's Cloudflare reader) leaves it out, so neither the
  tenant's view, which admits every line sharing a request id with the tenant's own invocation
  line, nor the service-grain view a tenant reads for its own services, nor the request list
  shows it. It is left out after the backend's `limit` is spent, so the readers ask again for
  what it took: one line more per request id, and a service-grain page filled from the window
  before it. It is the platform's counter, so its reason reaches no log line a tenant reads. No
  reader needs it today; the readiness report (follow-on 4) is to read it through a query of its
  own that opts in by name.
- **The signers count** envelopes signed and signing failures. The router's request line carries
  `wire: 'signed' | 'failed'` for a dispatch it tried to sign, and a peer invocation writes
  `{ router: 'wire-sign', kind, aud, outcome }` whichever the outcome; the control plane writes
  `{ substrat: 'wire-sign', issuer: 'platform', aud, outcome }` per call. Each carries a `reason`
  beside `failed`, and the control plane writes `outcome: 'skipped'` with `reason: 'stream'` for a
  streamed call to a route it leaves unsigned by design (none since Q5's answer, §3.6), so a readiness report never reads a deliberate
  skip as a signing failure. A failure names why (`unset`, the key form's refusal, `claims` for the
  encoder's own refusal, or `error` for anything else, an unreadable body included), never a key. Both signers decide through one function, contracts' `wireSignerOf`, so the
  reasons are the same on both. None of these is written while `sign` is off. A signer whose key will not import keeps sending the legacy
  headers and raises an alarm (`router: 'wire-sign-failed'` on the router's error log). Where
  every environment it signs for is still `dual`, that is degraded but serving. In a
  `signed-only` environment it is an outage that pages, and the fix is at the signer: its standby
  key (§6).
- **The cutover criterion** for one script: over the window (a week, or the hours a person sets), in
  the lines that script wrote at the version it runs, zero `legacy-accepted`, zero `dual-mismatch`,
  zero `fault`, and zero `refused:*` (a line with a `reason`, whatever its `outcome`) outside
  expected noise from clients that send nothing. The window is read hour by hour and added up, since the log store estimates a
  long window's counts. The version has to have run for all of it, and no schedule the app declares may be
  slower than it. A script with no line has nothing against it: the
  fleet's counts must be readable and show signed calls accepted before any script flips, and a
  refusal after it is a page, with `dual` one walk away. It was first written for a whole environment;
  one app's fault then held every other app, and test and production write to one log store, so either
  held both. §7's
  gate on `signed-only` reads exactly this. Reasons appear in counters only, never in an answer.

## 9. Rollout that breaks no live app

**Mixed fleets are the normal case**, and every combination works:

| | Router and control plane before signing | Router and control plane signing, legacy kept |
|---|---|---|
| **Vertical before the verifier** | today | the new headers are ignored, and the legacy secret is accepted as today |
| **Vertical with the verifier** | no key lists injected, so `legacy-only`: as today | `dual`: the signature is accepted, with the legacy path as fallback |

**The steps.** Each is its own pull request, and each says what to check and how to revert.

| Step | Changes | Revert | A human checks before the next step |
|---|---|---|---|
| 0 | This PR: RFC, K-58 draft, primitives. Nothing wired. | delete the files | the envelope format and the plan |
| 1 | The verifier, `dual`-capable, inert without key lists, in the platform's entry module (Q2) | revert the package | a pushed demo with no keys behaves exactly as before |
| 2 | Keys generated per environment, the standby keys with them. The uploader injects the lists, the deployment's name and the capability record, and refuses to inject a list `wireVerificationKeys` refuses. The first deployment in each environment given lists is a single canary, before the rest (`WIRE_KEYS_ROLLOUT=canary:<vertical>`, then `fleet`). The signers' `sign` flag on, `legacy` still on. The informational headers the router sends (the field-coverage sample, a peer call's parent request id) are listed by the entry as carrying no authority, decided by name (§5). Lands as two pull requests, the signers (follow-on 2) and then the uploader (follow-on 3); the check to the right is made once both are deployed. Test environment first. | `sign` off (refused by §7 once any environment is `signed-only`) | in test, a re-pushed demo counts `signed-accepted`, an untouched vertical counts `legacy-accepted`, and no envelope is refused (no `reason` but the untouched vertical's `missing`, whatever the `outcome`), each read from the environment's own log query (below) |
| 3 | The fleet re-uploaded so every live version the entry wraps carries the verifier and the lists. Readiness report and tooling. A version uploaded without the entry is not reached by any re-upload, and is named in the report until its author pushes again (§7). | none needed: `dual` accepts legacy | the report is clean, or lists only named exceptions, counters steady |
| 4 | Watch. Fix every `refused:*` and `dual-mismatch`. | none | the cutover criterion (§8) holds for the scripts about to flip; a script it holds stays `dual` at step 5, by name |
| 5 | A person flips one environment's down-channel to `signed-only` (test, then production), and the fleet is walked again. **The shared credential stays injected**, because the up-channel still uses it. | the setting back to `dual` and walk, or re-upload one deployment | full demo walk in test, zero `legacy-accepted` on the down-channel, every live app answering, its up-channel features included, field coverage still arming and peer-call lines still naming their parent (§5) |
| 6 | **On the critical path:** the up-channel goes, one PR each (below). It can run in parallel with steps 1 to 5, and nothing after it starts until it is done. | revert that PR | the feature works end to end on a test deployment, and the readiness report shows no live version still making that up-call |
| 7 | The uploader stops injecting the shared credential, the signers stop sending legacy headers, and the shared secrets are retired from every vertical path and rotated out. Gated by §7's two tests for every live version: its up-calls (step 6 complete for it) and its legacy down-checks (none, or each satisfied by the entry with a per-deployment value, Q10). A version never rebuilt fails both until Q10's values reach it. | inject it again and turn `legacy` back on | every environment `signed-only`, both of §7's tests hold for every live version, the report clean |

*Owner decision, 2026-12-08 ([#3374](https://github.com/substrat-run/substrat/issues/3374)):* the next
major of `@substrat-run/vertical-host`, which removes the up-call exports step 6 deprecated, is
released with step 7, not on its own.

**Where step 2 reads its counts.** No reader in this repo returns the wire line (§8), and the
readiness report that will is follow-on 4, which lands with step 3. So step 2's check is read
straight from the environment's Workers Logs, through Cloudflare's own query (the dashboard's query
builder, or the account's telemetry query API, the one `cf-observability.ts` calls): the events
whose `substrat` is `wire`, over the window since the canary was given its lists, counted by
`outcome`, with `reason` and `fault` beside it, for each deployment's script (`$metadata.service`).
The check is the table's, read on `reason` and `fault` as well as `outcome`: in `dual` an envelope
refused beside a valid legacy credential is written `legacy-accepted` with its `reason`, never
`refused` (§8), so a check on `outcome` alone would pass a canary whose envelopes fail some of the
time. It holds when, over the window:

- the re-pushed demo's script counts `signed-accepted` (more than zero), and zero lines with any
  `reason`, zero `legacy-accepted`, zero `refused` and zero `dual-mismatch`;
- the untouched vertical's script counts `legacy-accepted`, every one with `reason` `missing`, and
  zero lines with any other `reason`, zero `refused` and zero `dual-mismatch`;
- every script counts zero `fault`, except `no-nonce-store` on a call that keeps nonces from a
  version built before the store (follow-on 5).

The person who checks records the query and its counts on the step's pull request.
Follow-on 4 replaces this reading with the report's own query, over the same lines; from step 3 on,
the report is what every later check and §7's gate read.

**Step 6, the up-channel.** Each item moves one of a vertical's calls up to the control plane onto
its outbox, so it no longer needs the shared credential: outbound email (as the existing email
intent), connection consent (minted by the dashboard and recorded as an intent), and the prompt
to drain a scope sooner (dropped, or reduced to a coalesced wake that carries no identifier).
Most of these calls are made by package code bundled into the vertical when it was built, so a
step-6 PR changes what a version does only once that version is rebuilt and pushed. A version
never rebuilt keeps the up-calls it was built with.

**Step 6, proposed amendment (#3374). Not decided; the list above stands until it is.** The
inventory on #3374 found nine kinds of up-call across fourteen control-plane routes, not three.
Besides the three above, the newer ones are the scope's own wake (K-69), the sweeper's kick, the
delivery broker's drain ask (K-74), the connection relays, the mail-in address and the social
relay's self-heal. Writing each one to the outbox, as the list above does, fits only the calls
that can wait. Several need an answer now: a consent URL for the person who just pressed Connect,
a checkout, the bindings a screen lists. And the calls that matter most for latency are made from
inside a scope object, where the egress hop proves no caller. The amendment therefore sorts the
up-calls by whether they need an answer, and gives each kind one transport that the platform
wires at push, so the deployment holds nothing:

- **A call that can wait goes as a reference on a queue the platform binds per vertical** (#3367).
  This covers the drain prompts from the wake, the sweeper and the broker, outbound email, and
  writes recorded as intents. The message names a tenant, a scope and an id, and nothing else.
  The consumer reads what the id names from that scope's own outbox or intent table, so the
  scope's data stays the only copy. Which queue a message arrived on says which vertical sent it,
  so no credential is presented. A forged reference can at most make one of the sender's own
  scopes deliver its own pending work sooner, which is the bound `/internal/drain-scope` already
  holds. A scope object can send on its script's bindings, so the wake and the broker need no
  request path. This replaces both options the list above gives for the drain prompt: the prompt
  is neither dropped nor reduced to an anonymous wake, it becomes a write.
- **A call that needs an answer goes over a service binding to a control-plane entrypoint,**
  bound at push, whose caller identity the platform sets in the binding and the script cannot
  change. This covers the in-session consent URL, the checkout, the bindings read, the mail-in
  address and the social relay's self-heal. The control plane holds any tenant or scope a call
  names to that deployment's own, by the rule the relays already apply (a sibling its own install
  serves included). The binding is not a value: it cannot be read, copied or presented to
  another worker, so G1 holds.
- **Mail that carries a capability asks for its body to be cleared once it settles.** A
  confirmation or reset link is a capability. An email intent keeps its whole body in
  `_substrat_platform_requests`, and nothing deletes that table, so moving such a mail onto the
  intent as it stands would keep the capability at rest indefinitely. A vertical that stores the
  token only as a hash (ticket0's signup confirmation) would lose exactly that property. With the
  body cleared when the send is sent, refused or dead-lettered, the link is at rest only while its
  send is pending. This is a kernel change to the spine's semantics, so its pull request is a
  checkpoint, and it comes before any mail of that kind moves.
- **The up-channel code moves into the platform's entry,** where the supplied sweeper already
  is. A removal then reaches a deployment at its next upload or walk, rather than when its author
  rebuilds. Q10's per-deployment values stay the path for versions uploaded without the entry.

**Step 0 of the amendment is a spike,** on a test account, in a script dispatched the way a pushed
vertical is. It has to show two things: that the script can send on a queue producer binding, from
its fetch handler and from a Durable Object it defines; and that it can call a service binding to a
platform entrypoint, from both places, with an identity the platform set and the script cannot
change. If the queue half fails, the waiting calls stay intents, read by the pass and the scope's
wake as the list above has them. If the binding half fails, the answering calls use the
egress-proven caller on the request path, and a call made from inside a scope object moves onto
that path, as the social relay's self-heal already does.

**What it changes beside this step.** The delivery broker's drain ask is a waiting call. If the
queue is adopted, the broker asks on it, decided before its live receiver is released, so no
deployed version is ever built with the HTTP ask. The answers still owed on #3374 narrow as
follows. The drain prompt is answered by the queue. The relays are answered by the split. Still
open are the consent shape for a round started in session, which the binding makes possible but
the list above does not yet describe; the vertical with no outbox of its own (the platform's auth
server), which needs an intent table to write to; and the policy for versions never rebuilt, which
the entry narrows but does not end.

*Owner decision, 2026-12-11 ([#3374](https://github.com/substrat-run/substrat/issues/3374)), for the
drain prompts:* they go over the second of those two transports, a service binding, and not over a
queue. Every pushed script is given `SUBSTRAT_SCOPE_PROMPTS`, a binding to the control plane's
`ScopePrompts`, with the app in its `props`, which only an upload sets. The scope's wake, the sweeper
and the delivery broker ask over it with the request they made before, and with no credential. The
binding proves the app and not the install: the tenant and the scope are the script's claim, and an ask
is refused unless the directory has that scope on record as the app's, in that tenant. The most a
hostile app can do is hurry the drain of its own installs, which is the bound the list above accepts.
Why not a queue: the broker and the wake read the answer (who owns each phase, the delivery mode,
whether the ask was kept), and a queue gives none. `SCOPE_PROMPTS_WORKER` names the control
plane in an environment's config, and every script there gets it at its next upload. A script without the binding,
or on a kernel from before it, asks on the shared credential as it did.

## 10. The follow-on pull requests

1. **The verifier** with `dual` acceptance, the counters and the agreement check, behind the
   absence of key lists (inert until step 2). Not ready to merge without a test on workerd. This is
   `packages/control-plane-api/platform-entry/wire-gate.ts`, composed into the entry by
   `tools/platform-entry-emit.mts` and run on workerd in `platform-entry.workerd.test.ts`.
2. **The signers**: the router signs routes and its own calls, and the control plane signs its
   calls. Legacy headers unchanged, `sign` flag per environment, default off. Decided in its PR:
   - **What is signed.** The router signs every request it dispatches into the namespace as a
     `route` for the script it dispatches to (`aud`), with the tenant, scope, surface and vertical
     it resolved, and every peer invocation as a router `call` for the target's script, naming the
     scope the resolver chose and binding the exact body. It signs nothing it sends a static
     fallback binding, which no entry wraps, and never signs an end user's request to a path the
     entry reads as the internal surface, as a route or as a call. The control plane signs every
     call it makes to a deployment through one client factory, for the very script name it makes
     the dispatch stub from. Each attempt is signed afresh, a retry included (§4).
   - **What a platform call names.** The tenant and scope its own JSON body names (top-level
     `tenantId` and `scopeId`), else its query's, both or neither.
   - **A signer that cannot sign never fails the request**: it goes with its legacy headers and its
     whole body, and is counted (§8).
   - **A streamed call is not signed** (§3.6, Q5): it goes with its legacy header, its body unread,
     counted `skipped`. Superseded by Q5's answer: it is now signed with a stream marker.
   - **The informational headers** are listed as carrying no authority (§5).
   - **The keys**: their own pairs, `pnpm wire-keys` (§6).
   Notes it leaves for later follow-ons:
   - **Asset recovery.** The control plane reads a version's static files back from its archive
     script with no envelope and no identity (the in-place serve's asset recovery). The asset
     layer answers those before the worker runs; a path a version routes worker-first would reach
     the entry as an unsigned route instead, served in `dual` and refused in `signed-only`. Such
     reads are to be answered without the worker, or the readiness report (follow-on 4) is to name
     a version that routes them worker-first.
   - **Calls that name a scope alone.** Several platform calls name only a `scopeId` (the drain's
     event reads and marks, a scope's table reads), and a platform envelope names its tenant with
     its scope or neither, so they were signed naming neither. **Answered:** the control plane's client
     is resolved for a scope the caller holds, and its signer completes the pair from that scope: the
     tenant of a call that names a scope alone, the scope of a call that names a tenant alone (the
     delivery broker's reads and moves), both for one that names neither (a snapshot names its source
     and its copy). What a call names itself wins, and a call naming another tenant is not completed.
3. **The uploader** injects the key lists (standby keys included), the deployment's name and the
   state, and writes the capability record. It refuses a list `wireVerificationKeys` refuses before
   injecting it, and gives an environment's lists to one canary deployment first. A list that
   still will not load at a deployment is the counted `keys` fault (§3.4). Decided in its PR:
   - **What an upload gives.** Both uploads, a version's push and the in-place serve, give the
     script they go to `SUBSTRAT_WIRE_ROUTER_KEYS` and `SUBSTRAT_WIRE_PLATFORM_KEYS` (the lists as
     configured, trimmed), `SUBSTRAT_WIRE_AUDIENCE` (that script's own name) and
     `SUBSTRAT_WIRE_STATE`, as plain configuration the next upload rewrites. The state is always
     `dual` (`WIRE_UPLOAD_STATE`): no code that gives these can name `signed-only`, which is the flip
     (follow-on 7). A vertical cannot declare any of them: the `SUBSTRAT_` namespace is refused at
     push.
   - **Which deployments.** The control plane's `WIRE_KEYS_ROLLOUT`: unset or `off` gives none;
     `canary:<vertical>` gives them to that one vertical's deployments, its versions' scripts and
     its serving script; `fleet` gives them to every one. A setting it cannot read, a second
     vertical in a canary included, gives none, and is logged and recorded as an operational failure
     with the reason.
   - **The lists are judged first** by `wireUploadSettings`, through the same `wireVerificationKeys`
     the entry loads them with, with each list holding at least one key and the audience one the
     encoder carries. Lists it refuses are not given, and the log and the operational failure name
     the problem, never a key. Both uploads go through one helper, so a later upload path (the fleet
     walk) gives the lists by construction.
   - **Every upload records**, given lists or not (§7), after the upload succeeded. A record that
     cannot be written never fails the upload, which is done: it is logged and recorded as an
     operational failure, and the readiness report reads a deployment with no record as unknown.
     A record that contradicts itself is refused.
   Notes it leaves for later follow-ons:
   - **A deployment is given lists at its next upload.** A live deployment the rollout names but
     no upload has reached since (a scope bound to an older version's script, a preview) carries
     none until it is uploaded again: the fleet walk is follow-on 4, and the records are what it
     reads to know which are left.
   - **A bundle uploaded without the entry** is given the lists like any other, and recorded as
     verifying nothing (envelope none, with the entry's reason), for the readiness report to name.
4. **The fleet walk and readiness report**, with the gates on `signed-only` (standby keys listed,
   the cutover criterion, versions without the entry named, and every route a signer leaves unsigned
   by design, answered first; the streamed upload was the one, and is signed since Q5's answer, §3.6), on dropping a key (and its
   break-glass path), and on withdrawing the shared credentials (both of §7's tests). The signers'
   release gate on `sign` off and on non-signing builds goes into each signer's deploy workflow.
   The report reads the wire lines through a query of its own (§8), and takes step 2's reading
   over (§9). The counts in those lines originate in the deployment's own isolate, so the report
   corroborates them with a count taken on the platform side, for example the router's own count
   of the requests it sent each deployment over the same window. A deployment whose entry count is
   missing, or does not agree with the platform's within the expected loss of log delivery, is not
   ready, by name, whatever its own counts say. Key lists are pasted from the key tool's own output
   only (`generate`, `rotate`); its `doctor` refuses values that look like private material, but it
   cannot recognise every encoding of one.
   Lands as several pull requests. The first bounds and confines the record's read (#2559). The
   second is the walk, and decided:
   - **What it reaches.** Every script the registry names: each vertical's serving script, and every
     version's own script, the one a preview of it is routed to. Never a script the registry does not
     name, nor one whose name is the platform's.
   - **What it changes.** Only the four `SUBSTRAT_WIRE_*` settings, through the runtime's
     script-settings endpoint, without uploading the script again (`wire-settings.ts`). Every other
     binding goes back as read; a secret is never read or sent, and rides `keep_bindings`. What the
     settings give is `wireUploadFor`'s own rule (`wireUploadGiven`), so a walked script and an
     uploaded one are given the same. A script with no record is read back on every pass that
     reaches it: one whose modules hold no platform entry verifies nothing, and is skipped
     (`no-entry`), never recorded as verifying. One whose version holds no stored manifest, uploaded
     before manifests were kept, can't be read that way and is skipped too (`no-manifest`). A pass is
     refused before it walks anything while the
     settings are refused (the rollout setting does not parse, or the lists do not load), since giving
     every script nothing would withdraw the lists fleet-wide.
   - **How it runs.** A person's act (a staff sign-in, never a service token), a dry run unless told
     `apply`, a bounded pass that answers where the next one starts, one `walkWireAuth` admin row a
     pass and a `recordWireAuth` row a script changed. A script whose record already says it carries
     what is given is not read, so where the rollout was never set a pass makes no call at all; a
     confirming pass (`confirm`) reads every recorded script instead, and ends every walk, before any
     key is dropped. One script's failure is an operational failure when the pass applies, and the
     pass goes on; a vertical gone since it was listed is passed over.
   - **What it holds.** The walk re-reads before it writes and verifies after. A script's bindings
     are also written by its uploads and by a store attached to one of its scopes, so it is not run
     while a push or promote of the same vertical is in flight, and every walk ends with a mandatory
     confirming pass. A script it wrote and could not confirm is held (`walkHold` on its record, by
     binding name) until a person releases it or an upload of it writes a fresh record: the hold marks
     the record as it stands, or for a script with no record one that claims no lists (`unverified`).
   The third is the readiness report over the records (`POST /wire-auth/readiness`,
   `wire-readiness.ts`) and its gate predicates, and decided:
   - **What it is.** Advisory: it informs the person who flips the down-channel, drops a key or
     withdraws the shared credential, and no tooling enforces it until follow-on 7. Read-only: it reads
     the registry, the capability records and the walk's admin rows, and nothing else, and writes
     nothing; its record reads leave their access-log rows. A staff sign-in, never a service token.
     Paged like the walk, the same scripts in the same order.
   - **Unknown is never fact.** A script with no record, a held record and an `unverified` one are
     listed as unknown, and every gate blocks on unknown.
   - **Confirmed.** A record is trusted as current only when it was written after the last applied
     confirming walk began, which is why each walk row now records when its pass began (`startedAt`).
     That walk is read from the walk's rows and fails closed: anything short of a whole chain of
     applied confirming passes from the start of the fleet to its end, with no other applied pass after
     it, is unknown, and blocks `signed-only` and every key drop.
   - **The gates.** `signed-only` is blocked by every unknown script, a script without the entry, one
     given no lists, one that does not carry what the control plane gives now, a list with no standby
     beside the key in use, an unconfirmed record, a rollout that is not `fleet`, refused settings, and
     standing blockers: every route a signer leaves unsigned by design (`WIRE_UNSIGNED_ROUTES`,
     by method, path and reason; empty since the streamed upload is signed, §3.6), every script whose
     entry cannot verify a stream marker, the cutover counters, which it does not
     read yet, and, since follow-on 5, the nonce store no record can show yet. A key drop names the key, its issuer and when the control plane's list stopped naming
     it, and is blocked while the list still names it or would be left empty, by any script that still
     trusts it or lacks a key the list names now, by every unknown or unconfirmed script, and while the
     last confirming walk began before that moment. The credential withdrawal is blocked by its
     standing blockers until step 5 and Q10 are recorded; by every script whose bundle can still make
     an up-call with the shared credential, named with the families it can make (step 6, recorded per
     upload since #3374's decision (c): the uploader reads the route paths the uploaded modules name,
     `WIRE_UP_CALLS`, and the walk carries them), or whose record predates that reading; and by everything that blocks
     `signed-only` but that step's standing blockers: every script that does not carry and verify
     signed calls still needs the shared credential, one given no lists under a canary or with the
     rollout off included. Refused settings are reported alone, without the rollout state they hide.
     Every reason is a fixed sentence, naming at most a setting or a vertical. The answer is as of
     each record's recorded time, not live: the confirming pass runs immediately before any flip or
     drop, and the report after it.
   - **A streamed call is unsigned only to a listed route.** A streamed call to a route in
     `WIRE_STREAM_CALLS` is signed with a stream marker (§3.6). Otherwise the control plane's signer counts a
     streamed call to a route in `WIRE_UNSIGNED_ROUTES` as `skipped`, and one to any other route as
     `failed` (`stream-unlisted`), still sent as given, so a new streamed route shows in the counts until
     it is listed. A streamed read (#2514) is not one: its request has no body and is signed like any
     call, and only its response streams, which version 1 does not sign.
5. **The nonce store** in the scope object, for calls that change state. It fills the seam the
   verifier already calls (§4). Until it is live in a version, that version counts every call that
   keeps nonces (§4) as the `no-nonce-store` fault (§3.4), handed on as it came in `dual`, so step
   2's check reads those calls as faults, not refusals, and no environment can pass the gate to
   `signed-only`. Its PR keeps one thing the seam already holds, and decides one more:
   - the store a claim goes through is reached only at the claim, after the envelope's signature
     and every other check verify, and for the scope the verified envelope names, never for a scope
     read from the unverified one. The entry's seam (`nonceCache`) is called there and nowhere
     earlier, and its suite holds that a store is never reached for an envelope refused before the
     claim, so the store fills the seam without moving it;
   - a call that names a scope whose own object may not exist (a preview client's, or a configure
     call naming a preview or its parent) needs an explicit answer for where its nonce is spent, and
     so did a call that names a scope alone, until its signer could complete the pair
     (follow-on 2's note).
   It also counts an unscoped call that keeps nonces under a fault kind of its own (§4).
   The store for calls pinned to a scope lands first, and decided:
   - **Where it lives.** One spine table in every scope's own storage, built on both adapters from
     one kernel definition (`WIRE_NONCE_DDL`, in each `KERNEL_DDL`, held by `lint:spine-ddl`):
     `_substrat_wire_nonce_ledger`, keyed `(until_s, nonce)` without a rowid, where `until_s` is the
     Unix second after which a nonce may be forgotten. `until_s` is an integer, not ISO text, because
     the envelope states its times in Unix seconds and every comparison is numeric (Q4, amended).
     The key leads with `until_s` for two reasons. A replay is the same signed bytes, so it carries the
     same `exp` and reaches the same `until`, and the replay check stays one primary-key lookup. And
     the oldest row is the first in key order, so no second index is needed to find a row to reuse.
     The store first landed as two tables, the nonces keyed by the nonce with an index on `until_s`
     and a one-row count. A claim cost about 3.3 rows written, and #5385 replaced them: a scope that
     has them has its live rows carried into the ledger, in one transaction when its object starts and
     before any claim (`carryWireNoncesIn`). The two are then neither read nor written, and are left in
     place. A version from before the ledger finds them as it left them. Dropping them is a later change
     of its own. The carry runs at every start and copies only what the ledger lacks: once the old rows
     have expired, it writes nothing. A rollback to such a version starts from the nonces that version
     knew, and a start after it carries what it spent.
   - **One claim, both adapters** (`claimWireNonceIn`, through each host's `claimWireNonceLocal`):
     in one transaction it answers `false` for a claim after `until` or a nonce already held. Otherwise
     it records the nonce by rewriting the oldest row if that row's `until` is past, or else by adding
     a row, and refuses at the cap. It writes one row, a replay none, and the budget test in
     `packages/adapter-cloudflare/test/wire-nonce.test.ts` holds that per table. A row whose `until` is
     this second is still live and is not reused. No provisioned check: the call that provisions a
     scope spends its nonce there too.
   - **The cap.** At most 180 000 rows per scope (`WIRE_NONCE_CAP`): a row lives at most 180 s
     (an envelope's 120 s and 30 s of skew each side), the control plane makes its scoped calls one
     at a time per scope (at most 100 a second, so 18 000 rows, and ten times that), and a scope's
     object serves about 1 000 requests a second (180 000 rows). A row is added only when none has
     expired, so at the cap every row is live. The object keeps the row count in memory and counts
     again once after it starts. A remembered count is never below the truth, and a claim recounts
     before it refuses. The SQLite host, whose file several processes may open, counts on every claim
     that adds a row. A claim at the cap throws, and the entry takes it as the store's failure (counted as
     `nonce-store`; answered or, beside a valid legacy credential in `dual`, served, §3.4); the store frees a row as each expires.
   - **How the entry reaches it.** Through the host the vertical registered (§4), so a version carries
     the store once it is rebuilt on a current vertical-host and adapter. A bundle that registers no
     host, or a host from before the store, is the static `no-nonce-store`. The readiness report
     names the store as a standing blocker on `signed-only` (§7): in `signed-only` a version without
     it answers every scoped call that changes state with the fault, the counters see only versions
     that had such a call in their window, and no record says yet which versions carry it.
   - **Store-local and short** (§4): no dump carries it, a claim advances no write revision, and a
     load, restore, wipe or delete empties it, and a rewind returns it to the bookmark.
   Left open here and answered since: the streamed upload (§3.6, Q5), and the platform's calls that
   keep nonces and named a scope alone, a tenant alone or neither, counted `unscoped`, which its
   signer now completes from the scope the call's client is resolved for (follow-on 2's note).
6. **The up-channel removals**, one PR each (§9, step 6). On the critical path: they can start
   now, in parallel with 1 to 5, and the credential cannot be withdrawn until all are merged and
   live. Under §9's proposed amendment the order becomes: the spike; then the two transports (the
   per-vertical queue and the push-wired binding) and the clear-on-settle for mail; then one PR
   per up-call onto its transport, each keeping the old route accepted until step 7 and stating its
   deploy order and how a mixed fleet behaves.
7. **The flip**: the per-environment down-channel setting, triggered by a person, test first.
   Built as the control plane's `WIRE_DOWN_CHANNEL` (`packages/control-plane-api/src/wire-down-channel.ts`):
   a fleet walk gives `signed-only` only while §7's gate holds as the pass begins, reading §8's counts
   from the entries' `wire` lines, and records it; each script needs clean lines of its own and a
   bundle that can serve it (an entry that verifies the stream marker, and a scope
   host that keeps nonces, recorded as `nonceStore` from the bundle's text: the host registration, the
   claim and the table's DDL, all three, since every bundle holds the names alone); an upload follows the newest applied pass, and
   leaves a script that pass left `dual` as it is. The readiness report's `signed-only` gate is no
   longer advisory. The signers' release gate (follow-on 4's last part) is `tools/wire-release-gate.mjs`,
   run by both signers' `cf:deploy` before `wrangler deploy`: while any environment's control plane
   holds the setting, a signer without its `sign` flag, or a bundle without the signer, is refused.
   K-58 (c) took the setting away: a walk's own body asks for the flip and for the way back, and the
   release gate reads every signer's build on every deploy (`docs/target-architecture.md` has what holds now).
8. **Withdrawing and retiring the shared secrets** from every vertical path, after 6.
   Between the platform's own workers the proof is the binding: a named entrypoint that only a worker
   bound to it reaches, so no credential travels. Each caller finds out whether the other side answers
   there and otherwise calls as before, so the two can be deployed in either order.

## 11. Not in scope

- **Anything wired.** This PR changes no verifier (`assertPlatformCall` and `readRoutedNode` are
  untouched), no signer, the router, the control plane and the uploader not at all, and no
  deployed behaviour. The new module is on its own subpath (`@substrat-run/contracts/wire-signing`)
  and imports only its sibling `scope-store-envelope`, which this PR does not change. So nothing
  bundled today grows, and no store script's build changes.
- The nonce store, the counters, the readiness report and the key tool's new issuers: specified
  here, built later.
- The scope-store envelope, end-user authentication, permissions, and network reachability.
- Retiring or renaming any secret.

## 12. Decided questions

Each of these was argued as an open question and is now decided. The reasoning is kept beside
each decision.

**Q1. New key pairs, or the store keys?** **Decided:** new pairs, one per issuer, with the same
format, tool and runbook as the store keys. The router and the control plane already hold one
Ed25519 key each for scope stores, and the tag makes sharing them safe as cryptography: neither
protocol's message parses as the other's. But a leaked key would then open both channels, and
neither could rotate without the other.

**Q2. Where does the verifier run?** **Decided:** in the platform's entry module (#1893), which
hands the verified node to vertical-host. In vertical-host it would reach a deployment only when
that vertical is rebuilt and pushed again. In the entry, which the control plane uploads in front
of a bundle, it reaches that deployment at its next upload, including versions whose authors never
push again. K-52 already put the store's checks in the platform's entry and never in the code
behind it.

Three kinds of deployment are not reached that way, and the plan says so rather than assuming
them away:

- **A version the uploader sends without the entry.** The entry's own skip rules leave some
  older bundles unwrapped (one that already writes its invocation line itself, for instance).
  Such a version never verifies, so its environment cannot go `signed-only` while it is live.
  It blocks the flip, by name, until its author pushes again (§7). A wrapper for the verifier
  alone, which would not follow the entry's skip rules, could reach it. That was follow-on 1's
  choice, and step 1 does not build one: the verifier rides the entry, and such a version blocks
  by name until it is pushed again or retired.
- **A version whose default export has no `fetch`** (a class entrypoint). The entry is uploaded in
  front of it, but its stamp and its verifier both hand such an export back untouched: its `fetch`
  is a method of a class the runtime instantiates, which the entry could only reach by subclassing
  the vertical's own class. So it carries the entry and verifies nothing. The capability record
  must not mark it as verifying, and it blocks the flip by name, as above.
- **A version never rebuilt.** It keeps the up-call code it was built with (§9, step 6), so step 6
  is never complete for it. It also keeps its own legacy checks on the down-channel, on a routed
  request and on a platform call, which refuse everything once the credentials are withdrawn. So
  the credentials cannot be withdrawn while it is live unless the entry satisfies both of those
  checks with a value unique to the deployment and the control plane accepts the platform one for
  that deployment's own up-calls only. Q10 is that path; until a version's values reach it, the
  version blocks step 7 by name.

The entry variant still gets its own review in follow-on 1.

**Q3. How does a deployment learn its state?** **Decided:** an explicit per-environment setting,
injected by the uploader, with the safety of §5: no key lists means `legacy-only`, a missing or
unknown state reads as `dual`, and a wrong value fails toward today's behaviour. The legacy secret
stays injected through `signed-only` for the up-channel, and is withdrawn only at step 7.

**Q4. Where do nonces live?** **Decided:** in the scope object's own key-value storage, keyed by
nonce, with expiry at `exp + skew` and pruning on write. A spine table would need a migration on
both adapters, a migration-diff checkpoint and a spine-ddl change. Calls that change state are
few, so the store stays small. **Amended in follow-on 5:** a spine table after all, in the scope's
own SQLite on both adapters, created on every wake like the rest of the spine (no versioned
migration): every write in the scope object goes through one SQL handle, the self-hosted adapter
needs the same store, and the purge and the cap need an index (§10, follow-on 5).

**Q5. Large bodies.** **Decided:** buffer them. Version 1 has no streaming endpoint. If one is
ever needed, it gets a new field in a new version rather than a special case in this one.
**Amended in step 2:** one now exists, `/internal/connector-attachment-stream` (#2498), and version 1
does not sign it (§3.6). It needs its own answer before any environment goes `signed-only`: a new
envelope version that binds a declared length and a digest the producer states, or a different guard
for that one route.
**Answered:** a different guard for that one route (§3.6). The envelope, in either version, binds the call
with everything but its body: a stream marker in the body line names the length and the metadata header, and
the nonce stops the envelope being used twice. The bytes are checked after the fact: the control plane
compares the SHA-256 it computed while sending with the one the deployment stored, and on a mismatch removes
the attachment and raises the alarm.

**Q6. The lifetimes.** **Decided:** 60 seconds by default, 120 at most, 30 of skew, revisited from
the `refused:expired` and `refused:not-yet-valid` counts.

**Q7. Should a route bind its body?** **Decided:** no (§3.6).

**Q8. What proves the capability?** **Decided:** the uploader's record on the version, written
from what it built, never a declaration by the vertical (§7).

**Q9. A dual-mode disagreement** between the envelope and the legacy headers, both valid.
**Decided:** accept the call, answered through the legacy headers as today, since `dual` accepts
whatever either credential proves and refusing would break a live request for nothing. Count it as
`dual-mismatch` and surface it. A non-zero count is a router defect, and it blocks the
environment's move to `signed-only` (§7) until it is fixed.

**Q10. The shared credentials in a version that is never rebuilt.** Such a version, built
against a vertical-host older than the verifier, runs two legacy checks of its own on the
down-channel: one on a routed request and one on a platform call, each against the credential it
was given for that caller. It also presents the platform's credential on its up-calls, read from
the same place its platform-call check reads. Withdrawing the credentials at step 7 would make
both checks refuse everything (the router no longer sends the legacy headers either), and
replacing the platform's value with a unique one would break the up-calls, unless the control
plane accepts that unique value for that deployment and nothing else.

**Decided:** a per-deployment value for each legacy check, as a stepping stone. At upload
the platform mints, for each such version, one value per check and records which deployment they
belong to. The entry, having verified the envelope, satisfies both of the version's own checks
with them: it presents the routed identity the envelope proved, with the routed-request value,
and the platform-call value on a verified platform call. The control plane accepts the
platform-call value only on that deployment's up-calls, and an up-call made with it may name
only the tenants and scopes that deployment serves; anything else it names is refused. Neither
value acts as the platform or as another deployment, so the shared credentials can be withdrawn
from such a version at step 7.

**This is a bounded exception to G1.** For as long as such a version is live, its deployment
holds a value that one platform worker, the control plane, accepts, but only for that deployment's
own up-calls and its own tenants and scopes. The exception ends when the version is rebuilt (its
up-calls go with step 6) or retired. Until its values reach it, such a version stays on the shared
credentials, named, with a notice and a date (§7), and step 7 waits for it. Versions uploaded
without the entry cannot take these values at all, since the entry is what presents them; their
path is Q2's wrapper or retirement (§7).

## Evidence and limits

- **Shown.** The primitives' tests (`packages/contracts/test/wire-signing.test.ts`): a round trip;
  every refusal reason reached and every refusal the same frozen value; each line changed under
  the original signature refused as the signature; validly signed envelopes for another audience,
  method, target, body or scope refused for that; the clock edges and the lifetime bounds; issuer
  and kind separation, so the router's key cannot sign as the platform; key rotation with two
  ids; malformed inputs and the negative vectors; a call with no replay policy failing closed;
  only a claim of exactly `true` accepted; and the nonce cache consulted last. Each guard was removed in turn and a
  test failed every time. The vectors use the RFC 8032 test keys, and the test checks them with
  node's own Ed25519 and SHA-256 as well as with the module.
- **Shown, step 1.** The verifier in the entry
  (`packages/control-plane-api/test/wire-gate.test.ts`, against vertical-host's own
  `readRoutedNode` and contracts' own `assertPlatformCall`): with no key lists, or `legacy-only`,
  the vertical is handed the very request and its return value comes back unawaited, with nothing
  read or logged; every `dual` and `signed-only` path with its positive twin; one refusal body for
  every reason; the faults; and no legacy credential in any answer or line. Each guard was broken in
  turn and a test failed every time. On workerd (`platform-entry.workerd.test.ts`), the entry as
  uploaded: no keys and no line, `dual` with and without a legacy credential, a large call body
  read and handed on byte for byte, and a `signed-only` refusal beside its twin.
- **Shown, step 2, the signers.** `apps/router/test/wire-sign.test.ts` and
  `packages/control-plane-api/test/platform-wire.test.ts`: off by default, and off (every spelling
  but `on`, a key with no flag included) the router and the control plane send exactly what they
  sent before, request for request and argument for argument; on, each envelope names what the
  signer resolved and binds what it sends, beside the legacy headers; a key that is unset or will
  not import, and claims the encoder refuses, send the request unsigned with its whole body and
  count why; each retry is signed afresh. Every signed request is then judged by the entry's own
  verifier (`wire-gate.ts`): with no key lists, by the entry before it, and with no entry at all, it
  is carried and ignored; in `dual` it is `signed-accepted` with no mismatch, another audience's
  envelope is refused as such, and a call that changes state spends its nonce in the scope it
  names; in `signed-only` it is served on its envelope alone, field coverage still arms and a peer
  invocation keeps its parent id; a deployment listing both the key in use and the standby accepts
  either, and one the standby never reached refuses it. `apps/control-plane/test/wire-sign.test.ts`
  drives the drain through the control plane's client factory on workerd, the same as before with
  no key, signed for the serving script with one. `platform-entry.workerd.test.ts`: the signers' own
  requests through the entry as uploaded, with no key lists, served as before, no wire line.
  `tools/wire-keys.test.mts`: the key tool's wire family, no command echoing a private value.
- **Shown, step 2, the uploader.** `packages/control-plane-api/test/upload-wire-keys.test.ts`,
  through the real routes and the real uploader: under `fleet`, the push and the serving upload
  each carry both lists, their own name and `dual`, and record it; unset, `off` or left out, no
  upload carries anything, the bindings are those sent with no setting at all, and each records that
  it gave nothing; a canary gives only its vertical's deployments lists; a re-upload under `off`
  takes them back; lists the verifier would refuse, and a rollout setting it cannot read, give
  nothing and are recorded and logged as such, never with a key; a bundle without the entry is
  recorded as verifying nothing; a vertical declaring any of the names is refused before anything is
  uploaded; a record that cannot be written leaves the upload as it was; and no upload gives a state
  but `dual`. The record's contract suite runs on both adapters, with its faults in the directory
  audit suite: a refused admin row rolls the record back, and a refused write records no row.
- **Shown, follow-on 5, the nonce store.** `packages/kernel/test/wire-nonce.test.ts`, against a
  real SQLite: a nonce spent once and held through its last second, a claim after its window
  recording nothing, a purge of at most a batch with the count in step, the cap and its release on
  expiry, and only the claim's own statements written. `wireNonceContractSuite` on both adapters:
  scopes kept apart, a scope nothing provisioned yet, a copy and a restore starting with none spent;
  the host suite's export check holds that no dump carries the store. On workerd
  (`packages/adapter-cloudflare/test/wire-nonce.test.ts`): no write revision advanced, a spent nonce
  kept across an eviction, the cap failing the claim through the RPC. `wire-gate.test.ts`, over the
  self-hosted adapter's own host: the same envelope a replay in both states, a re-signed retry
  accepted, a bundle with no host or an older one counted `no-nonce-store`, a call naming no scope
  `unscoped`, a host builder that throws the store's failure. `platform-entry.workerd.test.ts`: the
  entry as uploaded over the adapter's own `defineScopeDO`, the replay refused. Each guard (the
  conflict clause, the window, the purge, the cap, the seam's scope, the seam itself, the
  bookkeeping path, the dump filter) was broken in turn and a test failed every time.
- **Not shown.** No envelope has yet met a deployed entry given key lists by a real upload: that is
  the canary, in an environment. A nonce store for calls that name no scope.
