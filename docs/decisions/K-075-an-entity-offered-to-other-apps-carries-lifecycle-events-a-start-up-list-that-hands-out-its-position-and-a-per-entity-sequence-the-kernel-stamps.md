---
id: K-75
date: 2026-12-09
layer: kernel
title: "An entity offered to other apps carries lifecycle events, a start-up list that hands out its position, and a per-entity sequence the kernel stamps"
status: accepted
aliases: []
amends: []
tracking: ["#4168"]
---

# K-75 — An entity offered to other apps carries lifecycle events, a start-up list that hands out its position, and a per-entity sequence the kernel stamps

> **Proposed 2026-12-09, ratified 2026-12-10**, from [rfc/one-model-for-shipped-code.md](../rfc/one-model-for-shipped-code.md)
> §5.7 and phase 3 of §8, on the evidence of [spikes/entity-contracts](../../spikes/entity-contracts/README.md)
> (#4168). Nothing of it is on `main`; what is built is in
> [target-architecture.md](../target-architecture.md) §3, and only there.
>
> **Ratified 2026-12-10 by the owner, with the recommended answer to each question below.**
>
> **Owner amendment 2026-12-11.** With each event the platform sends the number of the previous event
> that receiver was due. A receiver that subscribes to only some of an entity's event types sees jumps in
> the entity's own count that are no loss, so it compares that number with the last one it holds.
>
> **Owner amendment 2026-12-11 (#4489).** An event about an erased person is withheld from another app.
> It does not arrive with its envelope and sequence: the receiving app records it as a dead letter and no
> handler runs. The receiver hears of it at that entity's next event, whose previous number it does not
> hold.

**An entity contract is a member of an offer (D-89).** An app that lets other apps hold copies of an
entity offers its contract, and the contract has three parts.

- **Lifecycle events.** Created, changed, deleted and, where the entity declares merging, merged. A
  merge is one event on each entity (`merged` on the one that goes, `absorbed` on the one that stays),
  so each entity's own stream has no hole.
- **A paged start-up list.** Its first page hands out the stream position, read in the same invocation
  as that page. A consumer that starts from the list resumes the stream from that position, never from
  after the walk: a paged list is not a snapshot, and writes made during the walk reach the consumer
  only through the stream.
- **A dense sequence per entity**, stamped by the kernel on the outbox row at emit: the count of that
  entity's events up to and including this one. It is on the envelope, never in the payload, so an
  erasure that empties a payload keeps it.

**A consumer that does not handle merge and erasure is not installed.** A use of an entity contract
declares that it handles both. An event about an erased person is withheld from the consumer (owner
amendment above), and the contract says what the gap it leaves means: something happened to this
entity, and a consumer that needs the data reads the entity again.

**A gap is reported, never guessed.** A consumer whose last event about the entity is not the previous
one it was due (owner amendment above) holds the later event back and asks for the entity again. The broker delivers one entity's events in order (its ordering key is
the entity), so a jump means a loss, not a reordering.

**The pure host has the same contract**, held by one suite in `packages/contract-tests`, as the spike
already ran on both hosts with identical results.

## Why

**The spike found the two conditions that make a copy correct, and both are cheap.** Resumed from the
first page's position, every consumer rebuilt the producer's state exactly, on both hosts. Resumed from
after the walk, every consumer silently lost a rename and a deletion made during it. So the position on
the first page is not a detail: it is the contract.

**The sequence has to be the platform's.** A sequence the module writes into its payload goes with an
erasure, and the consumer then reports a gap that is not one. A sequence derived from the spine
survived the erasure and matched the module's own on every event. It is one index range count per
event over the index `ctx.versionOf` already uses, and it needs nothing from the module.

**The version that exists cannot tell a loss.** `ctx.versionOf` orders events, but an id that is not
dense cannot say one is missing. In the spike it ended in the same wrong state as the others and
reported nothing.

**Copies are where erasure fails quietly.** An app that keeps a copy of a person-bearing entity and does
not handle erasure keeps the person after the master erased them. Refusing the install is the only
point where the platform can say no before the copy exists.

## Alternatives rejected

- **The sequence in the payload.** Lost at erasure, and every module has to write it.
- **The entity's outbox id as its version.** Orders, but cannot report a gap.
- **A snapshot for the start-up list.** A consistent read of a whole entity table across pages is not
  something a scope can hold without holding its queue for the walk. The position on the first page
  gives the same result.
- **The consumer reads the entity again on every event.** It ties every consumer to the producer being
  up, and costs a call per event.
- **Reading the producer's tables.** Another module's tables are private (D-28); a copy is built from
  what the producer offers.

## What it changes in the build

- A spine column for the sequence on `_substrat_outbox`, stamped at emit on both adapters. It is a
  migration of the spine, so it is its own pull request, a migration checkpoint, and held by
  `lint:spine-ddl`.
- The position on a list's first page, and `readScopeHistory` resuming from it.
- The entity contract as a member of an offer in app-contracts, and the install refusal of a use that
  does not declare merge and erasure handling.
- The broker's ordering key per entity for a contract's events (K-74).
- A shared suite, from the spike's four scenarios.

## Questions the owner answered

The owner took each recommendation as the answer, ratifying on 2026-12-10.

| | Question | Answer |
|---|---|---|
| Q1 | Is merge required in every entity contract? | Only where the entity declares merging. Erasure is required always, since any entity may carry personal data later |
| Q2 | Does the kernel stamp the sequence at emit, as a spine column? | Yes. One indexed count per event, no module code, and it survives erasure. Its migration goes through the migration checkpoint in its own pull request |
| Q3 | Does the broker deliver one entity's contract events in order? | Yes, with the entity as the ordering key. Without it every consumer has to hold events back and reorder them itself |
| Q4 | How does an entity contract move to a new major while K-39 refuses emitting two versions of one event? | A new major is a new event type name (`…@2`), emitted beside the old one until the old major is retired. Routable dispatch (#128) is not needed for that, and stays postponed |
| Q5 | May an entity contract carry a person's name or address to a copy? | No. Names and addresses come from the platform-held profile copy K-63 decided, which the platform erases; an entity contract carries the person's id |
