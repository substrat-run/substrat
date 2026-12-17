---
id: D-92
date: 2026-12-09
layer: plan
title: "One W3C trace id follows a call through every hop; it correlates and never authorises, and a trace is read within one tenant, without content"
status: accepted
aliases: []
amends: []
tracking: ["#3368", "#3628", "#3472"]
---

# D-92 — One W3C trace id follows a call through every hop; it correlates and never authorises, and a trace is read within one tenant, without content

> **Proposed 2026-12-09, ratified 2026-12-10**, from [rfc/one-model-for-shipped-code.md](../rfc/one-model-for-shipped-code.md)
> §5.12 and phase 1 of §8, with who sees a trace from
> [rfc/broker-and-tenant-isolation.md](../rfc/broker-and-tenant-isolation.md) §9.1. Most of it is on `main`; the lake half is behind a switch that is off. What is built is in
> [target-architecture.md](../target-architecture.md) §11, and only there.
>
> **Ratified 2026-12-10 by the owner, with the recommended answer to each question below.**
>
> **Owner's answer, 2026-12-17, on the support grant of Q3.** A tenant admin gives it to one app's team. It
> lasts at most 7 days, 24 hours by default, and reaches back at most 7 days, 24 hours by default. What is
> read under it is narrowed to that app's hops, with other apps' hops omitted, and includes the lake's event
> envelopes. In v1 it is found through a link carrying the grant id. Giving it, revoking it and every read
> under it are admin-log rows in the granting tenant. The grant's store
> ([#4763](https://github.com/substrat-run/substrat/pull/4763)) and the control plane's routes
> ([#4766](https://github.com/substrat-run/substrat/pull/4766)) are built; the permission and the screens are
> not.
>
> **Owner's answer, 2026-12-17, on who holds the two support keys.** `dashboard:give-support-access`
> (give and revoke a grant) and `dashboard:read-support-traces` (read what a grant opens) go to `owner`
> and `admin` only; `member` and `viewer` hold neither. A dashboard `developer` role is a separate
> follow-up with its own permission checkpoint
> ([#4788](https://github.com/substrat-run/substrat/issues/4788)). The keys are in
> [#4771](https://github.com/substrat-run/substrat/pull/4771), open on this date.

**One W3C trace id per call, carried through every hop.** The router starts a trace or continues the
one a caller sent (`traceparent`), and every hop after it carries it under its own span: the dispatch
to an app, egress, a call between apps, a connector call, a store call, the broker's handoff and
deliveries, and a process (K-77). Every event a call emits, its consumers' included, records the trace
id on its outbox row; a job or process run records the trace it was started under, and its end events
carry it.

**A trace id is a correlation, never authority.** Anyone may send a `traceparent`, so nothing is
admitted, routed or billed by it. A trace is always read within one tenant: a hop of another tenant's
that carries the same id is never in the answer. A staff read is answered tenant by tenant.

**A trace carries ids, names, outcomes and times, never content.** A hop says which app and scope it
ran in, what it was called, how it ended and how long it took. An event hop is its envelope. No
payload, body, header or error text.

**Who reads a trace.** The tenant's admin reads their tenant's traces in full, across every installed
app. The platform's operators read them per tenant. An app's developer reads a tenant's trace only
under a time-bound support grant the tenant gives, and always their own test tenants.

**A gap is said, not drawn.** A trace read says which sources it read and which hops are owed but have
not arrived, so a source that has not received a hop never reads as a hop that did not happen.

**The lake keeps what outlives the logs.** Events and the broker's retries, pauses and dead letters are
read from the lake by trace id, so a trace stays readable after the request lines have aged out.

## Why

**A trace that stops at a hop is the failure this fixes.** Calls cross the router, egress, other apps,
connectors, stores and the broker; each kept its own line keyed its own way, and following one request
meant guessing at times. One id that every hop carries and records is the join.

**W3C Trace Context, not an id of our own.** It is what an app's own tooling, a browser and an outside
service already send and read, so a trace can start before the platform and continue after it.

**Continuing a caller's trace is safe because the id authorises nothing.** The worst a forged id can do
is join hops that do not belong together inside the forger's own tenant, since reads never cross
tenants. Starting a new trace at the router would cut a customer's own correlation for no protection.

**No content, because the trace is read by more people than the data is.** An operator, a developer
under a support grant and an admin all read traces. Content stays where its permissions are: in the
scope, and in the lake sealed per subject (K-74).

## Alternatives rejected

- **A platform request id of our own.** It works inside the platform and breaks at its edges, where
  W3C Trace Context is what everything else speaks.
- **Always start a new trace at the router.** Cuts the customer's correlation and protects nothing,
  since reads are per tenant.
- **Content in traces.** Every reader of a trace would become a reader of the data.
- **A hosted tracing vendor as the store.** It would hold every tenant's metadata outside the
  platform's own stores, beside the lake that already keeps the platform's history (D-5).

## What it changes in the build

- Each environment's events stream recreated from the schema that carries `trace_id`, then the switch
  that writes and reads it in the lake removed, so the column is always written and always read.
- The broker's delivery events read from the lake in every environment, not one pilot app.
- A step's writes stamped with the trace that started its process.
- The developer's view under a support grant, which is not built.

## Questions the owner answered

The owner took each recommendation as the answer, ratifying on 2026-12-10.

| | Question | Answer |
|---|---|---|
| Q1 | Does the router continue a `traceparent` sent from the internet, or always start a new trace? | Continue it, as it does today. The id authorises nothing and reads stay within one tenant |
| Q2 | How long is a trace readable? | As long as the lake keeps the events and delivery rows. The request lines stay at Workers Logs' retention; nothing extends it for tracing alone |
| Q3 | May an app's developer read a tenant's trace? | Only under a time-bound support grant the tenant's admin gives, recorded in the admin log. Never by default. Decided 2026-12-17: `dashboard:give-support-access` and `dashboard:read-support-traces` go to `owner` and `admin` only, `member` and `viewer` hold neither, and a `developer` role is a separate follow-up ([#4788](https://github.com/substrat-run/substrat/issues/4788)) |
| Q4 | Do we export traces to a tenant's own OpenTelemetry collector? | Not now. The trace view first; an export is a later, per-tenant opt-in |
| Q5 | Is anything about tracing sampled? | No. Every hop carries and records the id, and the request lines it is read from (Workers Logs) stay unsampled, as the owner decided on 2026-11-24. A trace with a sampled hop is a trace with a hole |
