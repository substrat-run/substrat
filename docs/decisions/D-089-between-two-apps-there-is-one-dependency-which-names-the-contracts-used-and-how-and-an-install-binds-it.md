---
id: D-89
date: 2026-12-09
layer: plan
title: "Between two apps there is one dependency, which names the contracts used and how, and an install binds it"
status: accepted
aliases: []
amends: []
tracking: ["#3535", "#3611", "#3977", "#4170"]
---

# D-89 — Between two apps there is one dependency, which names the contracts used and how, and an install binds it

> **Proposed 2026-12-09, ratified 2026-12-10**, from [rfc/one-model-for-shipped-code.md](../rfc/one-model-for-shipped-code.md)
> §5.4 and phase 2 of §8, with its contract half from [rfc/app-contracts.md](../rfc/app-contracts.md). It records two owner decisions already taken on 2026-12-08: the one
> `dependencies` declaration comes before the contracts, and it is additive while the old spellings
> keep working. What is built is in [target-architecture.md](../target-architecture.md) §3, and only
> there.
>
> **Ratified 2026-12-10 by the owner, with the recommended answer to each question below.**
>
> **Amended 2026-12-28, by owner decision.** Q5's answer is replaced: the old spellings are refused as soon
> as no running version writes one, read at `GET /old-spellings`, not on 15 March 2027. The refusal waits
> for no major, announcement or warning period: while the CLI is before 1.0 it comes in a minor whose
> changeset calls it breaking, and it is made at push, where `substrat push` loads the declaration, never
> by `@substrat-run/vertical-host` in an app already running.
>
> **Owner's answers, 2026-12-17.**
>
> - **Optional uses.** An app's use of a contract may be optional. The app works without a provider, and the
>   use is bound when an install offering the contract appears: automatically if exactly one install is a
>   candidate, otherwise on the peers panel. There is no backward binding from the plugin's install. For an
>   optional use this replaces the body's rule that a use no live install offers refuses the install. Not
>   built.
>
> - **Offers travel with a push (step 3-2).** A push sends each module's offers, and a bound use as the
>   person gets the offer's keys. Offers are in the permission registry, so widening one stops at the
>   permission checkpoint. Push and the registry's copy are
>   built ([#4747](https://github.com/substrat-run/substrat/pull/4747)). The keys a bound use gets
>   ([#4752](https://github.com/substrat-run/substrat/pull/4752)) are open on this date.
>
> - **Personal data (step 3-3), option A.** A personal output field is derived from the entity where
>   possible and declared otherwise. The receiving app's entry strips it for a caller not bound for personal
>   data. The people contract, `@substrat/identity.person@1`, is exempt. The declaration
>   ([#4754](https://github.com/substrat-run/substrat/pull/4754)) and the binding
>   ([#4758](https://github.com/substrat-run/substrat/pull/4758)) are built, and the strip is not.

**Between two apps of a tenant there is one dependency, and nothing else.** An app that uses another
declares one entry for it, in place of `calls`, consumed events with `from`, `delegations` and where it
takes its people from. The entry names the contracts it uses (app-contracts' *uses*), and for each one
how it is used: as the app or as the signed-in person, and with or without personal data. The serving
app does not name its consumers. It declares the contracts it offers (app-contracts' *offers*), which
replace its `peers`, its exported events, `provides` and `requires`. "Both sides declare it" means an
offer on one side and a use on the other, never each app writing the other's name.

**An install binds the dependency.** Each use is bound to one offering install in the tenant, by shape
and by the tenant's admin at install (app-contracts §5, guards 1 and 2). The binding is per tenant and
is what admits a call, a queued write or an event delivery between the two. A use that no live install
offers refuses the install, naming the contract.

**A push is checked against what is installed.** A push whose offer no longer fits a use bound to it in
some tenant is refused within the app's major, naming the tenant's install and the field (K-65: a
breaking change is a new major). An install is not retired while a live install is bound to one of its
offers.

**The declarations it replaces keep working until a stated end.** A push folds the dependency into the
declarations that run today, so both spellings push the same thing and may stand together. Once every
reader takes the dependency, the old spellings are refused at push from a stated release, never sooner
than 90 days after it is announced (amended 2026-12-28: as soon as no running version writes one).

**Not decided here.** What an entity contract promises (lifecycle, sequence, merge and erasure) is
[K-75](./K-075-an-entity-offered-to-other-apps-carries-lifecycle-events-a-start-up-list-that-hands-out-its-position-and-a-per-entity-sequence-the-kernel-stamps.md).
How a write in another app travels and answers is [D-90](./D-090-a-write-in-another-app-is-queued-in-the-caller-s-transaction-and-a-command-answers-done-accepted-or-refused.md).
The wire is K-58, K-66 and K-67. People stay K-63's: the use that takes an app's people is one entry
of the dependency, with K-63's bounded answer.

## Why

**Two apps hang together through six declarations, and each answers part of one question.** `calls`
and `peers`, exported and consumed events, `provides` and `requires`, `delegations`, and the people
master each say something about the same pair, in different files and with different checks
(app-contracts §2). A reviewer cannot read one place to see what two apps share, and the platform
cannot check a pair as a whole. One entry per pair, with the contracts inside it, is the one place.

**The spike found the pair's declarations round-trip, and found the one thing they cannot carry.**
Every demo's `calls`, `people`, `peers`, `delegations` and `consumes` lifted into one entry per pair
and lowered back byte for byte (#4165). Exported events, `provides` and `requires` name no other app,
so they have no pair to live in: they are offers. The serving side's `peers` and `delegations` can be
derived only once an entry names the operations it calls. Contracts are what name them. So the
dependency replaces the six declarations only together with offers and uses, which is why the contract
half is part of this record and not a later one.

**The serving side declares offers, not consumers.** A host that lists its plugins by name is the cost
one-model §5.13 names, and it means a new consumer needs the host's push. An offer is versioned with
the host's code, rendered in its `PERMISSIONS.md` (so a widened offer is in the permission diff), and
admits whoever the tenant binds to it.

**The check against installs is what makes a contract a contract.** Without it a host's push can break
an installed consumer in production, and the first anyone hears of it is a failed call. With a match by
shape, a push that keeps every bound use's shape breaks nobody, whatever else changes.

## Alternatives rejected

- **Keep the separate declarations.** Each is checked on its own, so nothing ever checks a pair, and a
  new kind of edge adds a seventh.
- **Each app names the other.** It is what `calls` and `peers` do today. A host then has to know every
  plugin by name, and a plugin is tied to one host app and its whole major (the cost app-contracts §1
  names for `substrat.plugin: { host }`).
- **Derive the dependency from the code**, from the routes and `door.peerAs` calls an app makes. Code is
  not a declaration a reviewer reads in a pull request, and a call reached through a variable is out of
  any reader's sight.
- **A tenant-wide graph the admin draws, with no declaration in the app.** It moves the contract out of
  the code that relies on it, so a push could not be checked against it.

## What it changes in the build

- A reader that takes the dependency in place of the fields it folds into (the router, the drain, the
  erasure fan-out, the install preflight).
- Offers and uses in the model, emitted into `model.json` and carried by the manifest (app-contracts
  build steps 1 and 2), with the comparison shared by push and install and mutation-tested before
  anything refuses on it.
- The binding per tenant at install, the install refusal and the retire guard (app-contracts step 3),
  kept in the tenant's own directory object (K-68), not the global registry.
- The push check against bound installs (step 4), and admission by binding, so a host stops naming its
  plugins in `peers` (step 5).
- The install review row the admin confirms (#3613).
- A stated release from which the old spellings are refused at push.

## Questions the owner answered

The owner took each recommendation as the answer, ratifying on 2026-12-10.

| | Question | Answer |
|---|---|---|
| Q1 | Does the serving app declare its side as offers only, never naming a consumer? | Yes. The host declares offers; the consumer's entry declares uses; the tenant's binding joins them. It is the only reading of "both sides declare it" that lets a plugin be written without the host's push |
| Q2 | Is the dependency keyed by app or by contract? An entry today names an app (`{ app, people? }`) | Keep the entry per app for now, with uses inside it. A plugin's uses must all bind to one host anyway (D-84), and an entry per app is what is built. An entry naming only contracts, bound to whichever app offers them, can follow when a second offering app exists |
| Q3 | What is the default for a use that says nothing about how it is used? | As the app, without personal data. Acting as the person and receiving personal data each have to be declared, and both are rendered in the permission diff |
| Q4 | When does a push that breaks a bound consumer get refused rather than warned? | From the release that builds the comparison, refused at once within a major. A warning period lets the break it exists to stop through; the way out is a new major (K-65) |
| Q5 | When do the old spellings stop being accepted? | At a major of the CLI and `@substrat-run/vertical-host`, announced at least 90 days ahead, and only once every app in this repository has moved and a push warns on the old spelling for that whole period (amended 2026-12-28, above) |
