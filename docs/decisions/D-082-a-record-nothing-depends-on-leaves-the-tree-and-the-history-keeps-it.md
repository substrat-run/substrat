---
id: D-82
date: 2026-11-29
layer: plan
title: "A record nothing depends on leaves the tree, and the history keeps it"
status: accepted
aliases: []
amends: [D-57]
tracking: []
---

# D-82 — A record nothing depends on leaves the tree, and the history keeps it

**`docs/` is for knowing what is decided, what is built and where the platform is going.** A dated
record that no living document and no code depends on is deleted. Git history is the archive, and
`git log --diff-filter=D --name-only -- docs/ spikes/` lists what left and at which commit.

Accepted by the maintainer on 2026-11-29. The pull request that carries this entry does each of
the following:

- **`docs/research/` is gone.** Three dated surveys of the outside world. What the plan took from
  them is already in the plan (§3, §7.2, §7.8), which now states it without the link. A later survey is
  not filed as a document: what it found, with links to its sources, goes in the proposal that needs it.
- **`docs/acceptance/` is gone.** The eight agent-loop run records. This is the part that amends
  [D-57](./D-057-the-agent-loop-acceptance-benchmark-is-retired-the-run-record.md), which retired the
  practice and kept the records. The retirement stands. So does what D-57 says is missing: nothing
  tests the unaided-agent claim, and a ninth run comes before that claim re-enters a pitch.
- **A spike keeps what it found, and not its code.** One file per spike, naming the commit that holds
  the experiment. The spikes of November 2026 were already written that way. Six older ones
  (`assistant-thread`, `k3s-sharding`, `model-phase`, `mtls-wasm`, `scope-store-binding`,
  `store-facets`) are reduced to it, and each says which commit holds its code.
- **`spikes/k3s-sharding` leaves the workspace.** It was the one spike that was a member, and its
  suite ran in CI on every change that reached the kernel or the SQLite adapter. That suite is gone
  with the code. What it showed is in the findings, which also say what it never showed: layers 2
  and 3 of the self-hosting question were not run.
- **A document about one demo lives under that demo**, in `demos/<name>/spec/`. Manyfold's content
  model and its UI brief moved there. The concepts of the two removed demos, and the test-run spec
  the first engines were cut from, are deleted: there is no demo to put them under.
- **`docs/roadmap/` is gone, and parked work is kept in issues.** Each entry there summarised a
  closed issue. The entry is now a comment on that issue, and the issue carries the `parked` label,
  so `is:issue label:parked` is the list. The issues stay closed until someone schedules the work.
- **`rfc/docs-restructure.md` is gone.** All four of its phases were executed, and the rules it
  arrived at are in `docs/README.md` and in `tools/docs-structure.mjs`, which enforces them.

## Why

D-57 kept the run records because four places cited them: kernel open question 15, a test suite in
`packages/boundary-lint` named after run 008, the root README, and `rfc/booking-social.md`. The root
README no longer mentions a run, and a test suite's name needs no file behind it. The other two, and
the kernel design's erasure section, now say what they took from the run in their own words, so none
of them needs the record to be read. Six of the eight records had no inbound reference at all.

The cost of keeping them was not disk. A reader, and an agent in particular, cannot tell a record
that still holds from one that does not, and reads both. Spike code is the sharper case: it is code
that describes an API as it was on the day the spike ran.

The inventory of live and mock dashboard screens that sat in `docs/roadmap/` shows the same thing
from the other side. It was a month old, and the gaps it ranked first had been closed since, so it is
deleted and not turned into an issue.

## What this does not decide

- **Records that living text still cites stay**, until that text is rewritten to stand without them:
  the consumed briefs that code comments cite by section, and a superseded RFC that three decisions
  link to.
- **Decision records are never deleted.** The log is append-only, so an older record may name a file
  that has since left the tree. [K-16](./K-016-in-scope-composition-demos-callout-spec-testrun-md-9-2.md)
  does: its title cites the test-run spec this entry removes.
