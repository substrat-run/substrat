---
id: D-100
date: 2026-12-24
layer: plan
title: "The platform verifies an app-defined connector's webhook before the app runs"
status: accepted
aliases: []
amends: ["D-64"]
tracking: ["#4806"]
---

# D-100 — The platform verifies an app-defined connector's webhook before the app runs

> **Decided by the owner, 2026-12-24** (#4806): build it as recommended. Built behind
> `CONNECTOR_WEBHOOKS`, which no environment sets. What is built is in
> [target-architecture.md](../target-architecture.md) §8, and only there. The OAuth consent round and
> token refresh for the same connectors (#4806's other half, #3565) are a separate change.

**An app's own connector (D-64) may declare that its provider calls back, and how the provider signs.
The platform receives the call, verifies it with a secret only the platform reads, and hands the app
only what it verified, after the provider has been answered.** [vertical-connectors.md](../architecture/vertical-connectors.md)
§9 listed webhook ingress as out of scope ("poll first"); this takes it in.

- **Declared.** `webhook: { scheme, secretField }` on the connector. The schemes are the ones the
  platform implements: `github` (`X-Hub-Signature-256`) and `slack-v0` (Slack's signing secret with its
  timestamp). An app names a scheme; it never supplies verification code.
- **The platform holds the secret.** `secretField` is a credential field that is secret, required, sent
  nowhere (`sentTo: { hosts: [] }`) and never injected. It is withheld from the connector's code on every
  call and from what an install review says the app sees (D-91).
- **Verified before anything runs.** A declared length over 1 MiB is a 413 before anything is looked
  up, the same for every id. The body is read up to 1 MiB, after the connection is found, and a larger
  one is answered as an unknown connection is; the signature is compared in constant time (Web Crypto's `verify`); a signed
  timestamp more than five minutes off is refused (`slack-v0`, the scheme that signs one); a body that
  is not UTF-8 is refused; a delivery already received is answered and runs nothing. Every refusal of a
  call that is not admitted or does not verify is one uniform 404.
- **Answered first.** The provider gets its answer before the app is called. Slack's
  `url_verification` challenge is answered by the platform and never reaches the app.
- **One connection-level call.** The verified delivery goes to the serving version as a `webhook` call,
  carrying every binding on the serving script, and answers what each scope lands, as a whole
  connection's sweep does (#3376). The platform lands it, as the connection, through each binding's
  operation. A delivery writes no connector state: deliveries run side by side under no lease, so the
  cursors stay the sweep's.
- **Push collapses the sweep's latency, never replaces it.** A delivery that fails after the answer, an
  oversized one, and a scope on other code, or moved to it while the connector answered, are the sweep's
  to land, when the connector declares a sweep; one with a webhook and no sweep has no floor, which is
  its author's choice. Work starts from the event (K-69).
- **Remembered by what is signed.** A delivery is remembered by its signature, so by the signed bytes and
  never by an unsigned header: for `github` the signature over the body, for `slack-v0` the timestamp and
  signature. The memory is one row per connection, at most 500 entries, each kept a day for `github`
  (which signs no time) and ten minutes for `slack-v0`. The same signed `github` body after its day, or
  after 500 later deliveries pushed it out, runs again as a duplicate; landings are already required to
  be safe to repeat.
- **Bounded before verification.** Each source and each connection id is held to a per-minute limit,
  and an id the directory did not know is answered from memory for ten minutes, before the body is read
  or the directory is asked. The limit is held per isolate.
- **Switching it on is a person's act**, after the limits have been confirmed against a run in TEST.

## Why

The poll floor works, but it adds latency and, for the providers that matter first (a code host's
events, a chat workspace's messages), asks people to paste long-lived tokens for a read the provider
would push. A first-party connector already takes signed callbacks (Stripe, #3189); an app-defined one
had no way to, because the signature needs a secret the app must not hold. Doing the verification in the
platform keeps D-91's line (app code names a credential and never reads it) and gives one mechanism the
first-party connectors can share (#3565).

## Limits and follow-ups

- The scheme is not in the permission registry, so declaring a webhook does not move the permission
  digest a promote acknowledges. What a delivery may land is still the binding's operation under the
  connection's standing grants, which are in it.
- A version of the same connector that declares no webhook (an install on an earlier major) is handed
  the field like any other secret field. Its code could make up data through its own sweep anyway, so
  this changes nothing about what a provider's call is trusted for.
- A named environment's own connection takes no webhook: it serves one scope on its own version, which a
  connection-level call does not reach.
- A connection with more than 100 bindings takes no webhook call; its sweep lands its deliveries.
- Only the two schemes above. A third is a platform change, not an app's.
