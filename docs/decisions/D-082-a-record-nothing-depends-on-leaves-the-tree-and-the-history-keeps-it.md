---
id: D-82
date: 2026-11-29
layer: plan
title: "A record nothing depends on leaves the tree, and the history keeps it"
status: proposed
aliases: []
amends: [D-57]
tracking: []
---

# D-82 — A record nothing depends on leaves the tree, and the history keeps it

> **Proposed 2026-11-29, not ratified.** The pull request that carries this entry also carries the
> removals it describes, so ratifying it is the same act as merging them.

**`docs/` is for knowing what is decided, what is built and where the platform is going.** A dated
record that no living document and no code depends on is deleted. Git history is the archive, and
`git log --diff-filter=D --name-only -- docs/ spikes/` lists what left and at which commit.

Four things follow, and the same pull request does each of them:

- **`docs/research/` is gone.** Three dated surveys of the outside world. What the plan took from
  them is already in the plan (§3, §7.2, §7.8), which now states it without the link. A later survey is
  not filed as a document: what it found, with links to its sources, goes in the proposal that needs it.
- **`docs/acceptance/` is gone.** The eight agent-loop run records. This is the part that amends
  [D-57](./D-057-the-agent-loop-acceptance-benchmark-is-retired-the-run-record.md), which retired the
  practice and kept the records. The retirement stands. So does what D-57 says is missing: nothing
  tests the unaided-agent claim, and a ninth run comes before that claim re-enters a pitch.
- **A spike keeps what it found, and not its code.** One file per spike, naming the commit that holds
  the experiment. The spikes of November 2026 were already written that way. Five older ones
  (`assistant-thread`, `model-phase`, `mtls-wasm`, `scope-store-binding`, `store-facets`) are reduced
  to it, and each says which commit holds its code.
- **A document about one demo lives under that demo**, in `demos/<name>/spec/`. Manyfold's content
  model and its UI brief moved there.

## Why

D-57 kept the run records because four places cited them: kernel open question 15, a test suite in
`packages/boundary-lint` named after run 008, the root README, and `rfc/booking-social.md`. The root
README no longer mentions a run, and a test suite's name needs no file behind it. The other two, and
the kernel design's erasure section, now say what they took from the run in their own words, so none
of them needs the record to be read. Six of the eight records had no inbound reference at all.

The cost of keeping them was not disk. A reader, and an agent in particular, cannot tell a record
that still holds from one that does not, and reads both. Spike code is the sharper case: it is code
no gate compiles or runs, so it describes an API as it was on the day the spike ran.

## What this does not decide

- **`spikes/k3s-sharding` keeps its code.** It is a workspace member and its suite runs in CI, so
  removing it removes tests, which is a different decision from removing a document.
- **Records that living text still cites stay**, until that text is rewritten to stand without them:
  the consumed briefs that code comments cite by section, the concepts of the removed demos that two
  engines and a decision cite, and a superseded RFC that three decisions link to.
- **Decision records are never deleted.** The log is append-only.
