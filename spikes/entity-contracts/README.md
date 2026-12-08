# Entity contracts: a start-up list and a sequenced stream (the spike)

Evidence for the row "Entity contracts" in
[target §3](../../docs/target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency),
proposed in [one-model-for-shipped-code.md](../../docs/rfc/one-model-for-shipped-code.md) §5.7: a
contract carries lifecycle events, a paged list for start-up and a sequence number per entity. It asks
one question: **does a consumer rebuild an entity's state from the paged list and the event stream
without gaps, on both hosts?**

Only the findings are kept here (D-82). The experiment ran from commit `0f5546693` (full sha
`0f5546693f7d5103efd75452797f29284b44b719`), on the branch
`ao/substrat-739/spike-entity-contracts-code`, which holds nothing else. The paths named below
(`packages/contract-tests/src/entity-contract-module.ts`, `entity-contract-suite.ts`, the two
`entity-contract-spike.test.ts` files and `spikes/entity-contracts/run-output.txt`) are in that
commit, not in this tree.

**The short answer.** Yes, on both hosts, with identical results, under two conditions:

1. **The stream resumes from where it stood before the list's first page**, not after its last.
   The list is paged, so it is not a snapshot: each page is its own invocation, and writes land
   between them. Resumed from the first page's position, every consumer rebuilt the producer's state
   exactly. Resumed from after the list, every consumer lost a rename and a deletion silently.
2. **The sequence number is outside the payload.** An erasure nulls the payload and keeps the
   envelope, so a sequence the module writes into its payload goes with it, and the consumer reports
   a gap that is not one. A sequence derived from the spine (the count of the entity's outbox rows up
   to the event) survived, matched the module's own sequence on every event, and needs nothing from
   the module.

A dense sequence is what tells a consumer something is missing. The version the platform has today
(`ctx.versionOf`, the entity's newest outbox id) orders events as well, but cannot tell a missing one
from none.

## Method

A fixture module, `@test/entity-contract`, registered on both hosts through the contract-test kit
(`SqliteScopeHost` in node with every preload CI runs; `CloudflareScopeHost` in workerd through
`@cloudflare/vitest-pool-workers`, vitest 5.0.5, wrangler 4.169), run on 2026-12-08 at `origin/main`
`92b687e12`. Its entity, `ec-thing`, has a lifecycle:

| Operation | Event on the entity |
|---|---|
| create | `ec.created` (id, name, seq) |
| rename | `ec.renamed` (id, name, seq) |
| delete | `ec.deleted` (id, seq) |
| merge `from` into `into` | `ec.merged` on `from` (id, seq, into), and `ec.absorbed` on `into` (id, name, seq, from) |
| list | a keyset page over the primary key, each row with its name, `seq`, derived sequence and version; the first page also returns the stream's position |
| since | `readScopeHistory` from a watermark, each entry with its derived sequence |

A merge is one event on each entity, so each entity's own stream stays dense.

Three consumers read the same list and the same stream, and differ only in what they order an
entity's events by:

| Consumer | Orders by | Applies an event when | Reports a gap when |
|---|---|---|---|
| payload | `seq` in the payload, stamped by the module | its `seq` is above the last applied | its `seq` is not the last applied plus one, unless it is the entity's end and the consumer never saw the entity |
| derived | the count of the entity's outbox rows up to the event | the same | the same |
| version | the event's outbox id, against `ctx.versionOf` | its id is above the last applied | never: ULIDs are not dense |

The check is each consumer's live state (id to name) against a fresh walk of the producer's list,
plus the gaps each reported. Four scenarios, each in a fresh scope:

1. **Resume from the first page's position.** Seven things, two renamed. The walk pages three at a
   time. Between pages 1 and 2: a listed thing renamed, an unlisted one renamed, one created inside the
   range already paged (so never listed), one created after it, an unlisted one deleted, an unlisted
   one merged into a listed one. Between pages 2 and 3: a listed thing deleted and the never-listed one
   renamed. One more rename after the walk. Then the stream from page 1's position.
2. **Resume from after the list.** The same walk and writes, then the stream from the position read
   after the last page, then the never-listed thing renamed once more.
3. **An erasure.** A thing created and renamed under a data subject, renamed once more without one,
   the subject shredded, then the stream from before its creation.
4. **Redelivery.** Scenario 1's stream delivered twice.

## Results

All four scenarios passed on both hosts, and every `[ec]` line in `run-output.txt` is identical
between them.

| Scenario | payload | derived | version |
|---|---|---|---|
| 1. Resume from page 1's position (10 events) | equal, no gap | equal, no gap | equal |
| 2. Resume from after the list | **wrong**: `a` still `a0` (renamed `a1` during the walk), `d` still live (deleted during the walk); gap `b: 0 -> 3` | the same | the same wrong state, **no gap reported** |
| 3. Erasure (payloads now null, null, kept) | `p2`, but two events carry no sequence and a false gap `p: 0 -> 3` | `p2`, no gap | `p2` |
| 4. Redelivery (9 events twice) | equal, no gap | equal, no gap | equal |

In scenario 1 the module's `seq` and the derived sequence were equal on every one of the ten events.

What scenario 2 shows, in order:

- **A paged list is not a snapshot.** `a` was renamed after page 1 listed it, and `d` deleted after
  page 1 listed it. Neither shows in any later page, so only the stream can carry them, and only if
  it starts no later than the first page. A list that hands out its position on the first page is
  enough. One position taken after the walk is not.
- **A dense sequence detects a loss only when the lost entity is heard from again.** `b` was created
  in the range already paged, so the list never showed it. Its next rename arrived at `seq` 3 with
  nothing before it, and both dense consumers reported the gap. `a` and `d` were never touched again,
  so no consumer could know. A sequence per entity is a check on a stream, not a substitute for
  resuming from the right place.
- **The version cannot report a gap.** It applied `b`'s late rename, ended with the same wrong state
  as the others, and said nothing.

What scenario 3 shows: the two shredded events still come through the stream with their envelope,
type and entity, so a consumer knows that something happened to `p`. With the sequence in the
payload it cannot tell what, or in which order, and the third event then reads as a jump from 0 to 3.
With the derived sequence the stream stays dense: the consumer applies the two erased events as
"something happened, name unknown", and the third restores the name. A consumer that needs the name
after an erasure has to read the entity again, which a contract should say.

## What it costs, and what it means for the design

- **The platform can stamp the sequence itself.** The derived sequence is
  `COUNT(*) FROM _substrat_outbox WHERE entity_type = ? AND entity_id = ? AND id <= ?`, an index range
  scan over `_substrat_outbox_entity (entity_type, entity_id, id)`, which exists for `ctx.versionOf`.
  Stamped once on the outbox row at emit time it would cost one such count per event, and survive an
  erasure as `versionOf` does. That is a spine column, so it is a migration checkpoint in its own PR.
- **It inherits `versionOf`'s hole.** A mutation that emits nothing moves neither (pinned in
  `entityVersionContractSuite`). The contract's "every mutation emits" stays a review rule until the
  `concurrency`-against-`emits` check (#129) exists.
- **A merge is two events.** One on each entity keeps each stream dense. A single event about two
  entities would put a hole in one of them.
- **The start-up list hands out its position.** `readScopeHistory`'s watermark rule (keep the last
  applied id) is the right resume rule, and the list's first page has to give the starting id, read in
  the same invocation as that page.

## What this does not answer

- **Across apps.** The consumer is the test itself, reading the producer's scope through its own
  operations. A consumer in another app receives events through
  [cross-vertical events](../../docs/architecture/cross-vertical-events.md) or the broker, with its
  own ordering (#3488's delivery key per entity), retries and dead letters. Whether a gap the sequence
  reveals can be repaired by asking the producer again is not tried.
- **Out-of-order delivery.** Every stream here is in outbox order. A consumer that receives `seq` 3
  before 2 would report a gap and skip 2 as stale; it has to hold 3 back instead.
- **Two majors side by side.** K-39 refuses emitting two versions of one event, which the row's
  contract would need.
- **Production size.** Ten events per scenario, one scope each, local only.
