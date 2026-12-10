---
id: D-93
date: 2026-12-09
layer: plan
title: "A local run speaks the hosted contract: network parts go through the hosted call contract, held to the declared hosts, and answer from recordings"
status: accepted
aliases: []
amends: []
tracking: ["#3379", "#3420"]
---

# D-93 — A local run speaks the hosted contract: network parts go through the hosted call contract, held to the declared hosts, and answer from recordings

> **Proposed 2026-12-09, ratified 2026-12-10**, from [rfc/one-model-for-shipped-code.md](../rfc/one-model-for-shipped-code.md)
> §4.3, §5.12 and §7.10, with the mock profile of [rfc/connector-scripts.md](../rfc/connector-scripts.md)
> §4. The local half for an app's own connectors, recordings and model calls is
> on `main`; what is built is in [target-architecture.md](../target-architecture.md) §11, and only
> there.
>
> **Ratified 2026-12-10 by the owner, with the recommended answer to each question below.**

**What runs on a developer's machine speaks the contract the hosted platform does.** `substrat dev` and
`substrat serve` run an app's network parts through the same call contract a deployment serves, with
the same matcher and refusal the egress worker applies, so a call the hosted platform would refuse is
refused locally, in the same words.

**A network part answers live, from a recording, or from a mock profile.** A recording is made locally,
kept under the project's `.data/`, and leaves it only scrubbed (`substrat recording scrub`); a replay
refuses an unscrubbed recording from anywhere else, and refuses a request its recording did not hold,
with no fall-back to the provider. A recording selected per exact (tenant, app, environment, scope) is
a **mock profile**.

**A mock profile is hosted too.** A preview, a fork and CI run the real connector code and the real
call contract against a mock profile, selected per environment or per scope, instead of stubs written
by hand in each suite. Answering from a recording is not an outward effect, so an inert scope (#2005)
may reach one.

**No credential and no model key on the laptop.** A model call goes through the platform with a
short-lived token for the signed-in member's workspace, filed on that workspace's ledger. A platform
connector is reached locally through a mock profile, or later through an authenticated proxy where the
platform opens the connection and makes the call; its credential never leaves the platform.

**Where local and hosted still differ, a gate catches it.** The app's own code runs on node, not in
workerd behind a router. The differences found so far (a Durable Object's pattern and parameter
limits, an unbound `fetch`, a node import in a worker) are each held by a preload every node suite
runs or a lint CI runs, and a newly found one gets the same.

## Why

**Every difference between local and hosted was found after a suite passed on node and failed
hosted** (#1655, #1786, #1291, #2245). A local run that is a different topology is a second platform
nobody deploys. Running the network parts through the hosted contract removes the largest of those
differences, the connector seam, where the stubs were.

**A recording is what makes a connector testable without its provider**, and a scrubbed one can be
shared: a builder can run a connector they hold no credential for, and CI can run the real code. A
recording of real calls can hold customer data, which is why scrubbing is the only way out of `.data/`.

**The laptop holds nothing the platform guards.** A credential or a model key copied to a laptop is out
of the platform's reach for good. A token that is good for one workspace's model calls for a short
time, or a proxy that makes the call, gives the developer the capability without the secret.

**A full local emulation of the platform is not the goal.** Running the router, egress and the control
plane locally would be a second implementation of the platform that drifts like any other. The
contract is what has to be the same; a gate per known difference covers the rest.

## Alternatives rejected

- **Stubs written by hand in each suite** (today, for most connectors). They agree with their author,
  not with the provider, and drift from the contract.
- **A full local copy of the platform** (router, egress, control plane on the laptop). A second
  platform that drifts.
- **Everything through a tunnel to the hosted platform.** It needs a network, a hosted preview per
  developer, and custody of the developer's session; it is kept for debugging a preview, never
  production.
- **Real credentials on the laptop.** Out of the platform's reach once copied.

## What it changes in the build

- Mock profiles hosted per environment or scope, for previews, forks and CI, with an inert scope
  allowed to reach a recording-backed connector.
- Platform connectors reachable locally, first through a mock profile, then through an authenticated
  proxy.
- The app's own `fetch` outside connectors held locally to `substrat.outbound` by the egress matcher.
- Where a hosted recording is stored and who may upload one.

## Questions the owner answered

The owner took each recommendation as the answer, ratifying on 2026-12-10.

| | Question | Answer |
|---|---|---|
| Q1 | Is an app's own `fetch` outside a connector held locally to its declared hosts? | Yes, refused locally as the egress worker refuses it, with a flag to turn it off for a session. A call that works only locally is a bug found late |
| Q2 | How does a local run reach a platform connector? | A mock profile first. The authenticated proxy of connector-scripts §4 later, for a signed-in member, against a preview's connection only, never production's |
| Q3 | Where do hosted recordings live, and who may upload one? | Per app and environment, scrubbed only, uploaded by the app's builders. A preview, a fork or CI reads them; production never answers from one |
| Q4 | May an inert scope (a preview or a fork) reach a recording-backed connector? | Yes. A recording sends nothing outward, which is what inert protects |
| Q5 | Does the app's own code run in workerd locally by default? | Not as a rule now. `substrat serve` runs it in workerd for whoever wants the hosted runtime; `substrat dev` stays on node, with the preloads and lints that hold each known difference |
