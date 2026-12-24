---
id: D-99
date: 2026-12-24
layer: plan
title: "The platform verifies an app-defined connector's webhook before the app runs"
status: accepted
aliases: []
amends: ["D-64"]
tracking: ["#4806"]
---

# D-99 — The platform verifies an app-defined connector's webhook before the app runs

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
- **Verified before anything runs.** The body is read up to 1 MiB; the signature is compared in
  constant time (Web Crypto's `verify`); a signed timestamp more than five minutes off is refused; a
  delivery already received is answered and runs nothing. Every refusal is one uniform 404.
- **Answered first.** The provider gets its answer before the app is called. Slack's
  `url_verification` challenge is answered by the platform and never reaches the app.
- **One connection-level call.** The verified delivery goes to the serving version as a `webhook` call,
  carrying every binding on the serving script, and answers what each scope lands, as a whole
  connection's sweep does (#3376). The platform lands it, as the connection, through each binding's
  operation. A delivery writes no connector state: deliveries run side by side under no lease, so the
  cursors stay the sweep's.
- **Push collapses the sweep's latency, never replaces it.** A delivery that fails after the answer, an
  oversized one, and a scope on other code are the sweep's to land. Work starts from the event (K-69).
- **Bounded memory.** The ids of recent deliveries are one row per connection, at most 500, each kept a
  day for `github` (which signs no time) and ten minutes for `slack-v0`. A `github` delivery replayed
  after its day runs again, as a duplicate; landings are already required to be safe to repeat.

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
- A named environment's own connection takes no webhook: it serves one scope on its own version, which a
  connection-level call does not reach.
- A connection with more than 100 bindings takes no webhook call; its sweep lands its deliveries.
- Only the two schemes above. A third is a platform change, not an app's.
