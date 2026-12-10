---
id: K-78
date: 2026-12-10
layer: kernel
title: "A page is kept current by running its reads again as the person, and a watch tells nothing the same read would not"
status: proposed
aliases: []
amends: []
tracking: ["#4361"]
---

# K-78 — A page is kept current by running its reads again as the person, and a watch tells nothing the same read would not

> **Proposed 2026-12-10** by [rfc/live-client.md](../rfc/live-client.md), on the evidence of
> [spikes/live-rerun](../../spikes/live-rerun/README.md). Nothing of it is built.

**What a page watches is a declared read and its input**, never an entity or an event. After a commit
the scope runs the read again as that person, through the operation's own parse, checks and output
schema, in a transaction that is always rolled back. It sends the answer only if it differs from the
one the page has.

**A watch tells a person nothing that the same read, sent as a request at that moment, would not.**
This replaces the rule that a live frame is a hint and never data (#938). A change the person cannot
see sends nothing, not even that something changed. A refusal is an answer.

**Every commit makes every watched read suspect.** Knowledge of which tables a read used may only skip
runs, anything unknown is run, and the filter is checked against a run without it at least every five
minutes while a page is visible. A read that depends on time or on something outside the scope is marked
partly live, and the page asks for it again on an interval. No read is silently stale. The comparison is
of data: a random cursor or the passing of time is not a change.

**One function answers a set of reads in one moment, on both hosts.** A request and a commit are two
ways to trigger it.

**A socket carries data for at most five minutes after its handshake.** After that the page comes back
through the router and sign-in before it gets more, and is not told whether there is more. A scope that
knows it is suspended answers nothing on any socket.

**The live channel of #938 stays as it is** for a reader that holds no permission, such as a website
widget, and gains no new use.

## Why

**The old rule protected against showing a row to someone who may not read it.** It did so by sending
no rows. Running the read as the person protects by the same check that guards the request, and it also
covers what a hint misses: the person whose access was just withdrawn, a change no event names, and a
row an event's entity has no permission path from.

**A hint does not save the scope work.** Measured in local workerd, a correct hint followed by a read
takes about a quarter more scope time than running the read and sending it, and it adds a request and a
round trip for every open page.

**Table knowledge as a filter, not as the source of truth, makes a mistake cheap.** A wrong declaration
or derivation leaves a page stale with nothing red. Here what the filter does not know is an extra
run, and what it gets wrong is put right within minutes and logged.
