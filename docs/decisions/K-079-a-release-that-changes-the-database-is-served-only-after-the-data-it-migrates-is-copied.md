---
id: K-79
date: 2026-12-11
layer: kernel
title: "A release that changes the database is served only after the data it migrates is copied"
status: accepted
aliases: []
amends: ["K-33", "D-37"]
tracking: ["#286", "#3314"]
---

# K-79 — A release that changes the database is served only after the data it migrates is copied

> **Decided by the owner on 2026-12-11**, as item 6 of that day's list: "Jag godkänner 1-22" ("I approve
> 1 to 22"). The item asked four questions, and each was answered as proposed: a failed copy refuses the
> release, the people who may acknowledge the database change may release without a copy, the copy is a
> backup in the platform's own store, and it is kept for 30 days.
>
> **Amended by K-84 (2026-12-22, awaiting the owner).** The backups of a deleted app, the copy its reap leaves
> among them, end 30 days after the delete at the latest.
>
> **Amended 2026-12-26, by owner decision: a copy that is skipped refuses the release too.** An install whose
> script serves a copy marked as carried away has none of its data there, so no copy of it can be taken. Such a
> release went on and named the install afterwards. Now it is refused, with nothing changed, until a person
> acknowledges each such install by name. No acknowledgement is given automatically or by an agent.
> The same day, the owner extended it to the installs that get no copy at all: a platform-owned app's
> are copied now, and a listed app's, or an earlier major's, are released only once a person acknowledges
> how many installs in how many teams go without one.

**The copy comes before the new code.** K-33 and D-37 serve a promoted version first and then move the
installs onto it. The copy of each install was part of that second half, so it was read through code that was
already replaced, and one that failed left the version live with no copy. Now the order is: every gate, the
copies, the channel, the serve, the installs.

**A copy that fails refuses the release.** Nothing is changed: prod names the version it named, the old code
runs, and no acknowledgement is recorded. If one install of several cannot be copied, the release stops
there. The copies already taken keep their ordinary end.

**A copy that would be skipped refuses the release too, until a person names the installs.** An install
whose script serves a copy marked as carried away (its data went into its facet or another script, and what is
left is wiped) holds none of its data there, so there is nothing to copy. The release is how such an install is
served from its data again, so it must stay possible. But it is refused first, after every other gate and
before anything moves, and the refusal names every such install with why, in one answer (`pre_promote_copy_skipped`).
The person goes on by naming those installs, `acknowledge.copySkipped`, `--copy-skipped <id,…>` in the CLI, and a
box in the dashboard's promote dialog that lists them. An install the release finds that the acknowledgement
does not name refuses it again, so the acknowledgement covers what was shown and no more. It needs a current
review, as `withoutCopy` does. It is recorded on the promote's audit row with the installs named.
`withoutCopy` does not stand in for it: a person often gives that for the one install whose copy failed, before
any skipped install was shown. An automatic release never carries either.

**A platform-owned app's installs are copied too, and installs that get no copy are counted.** A platform-owned
app's installs are copied the same way, in every team they run in, up to 20 in one promote. The copies run in
turn inside the promote's own request, and a copy's size is not known before it is taken, so the bound counts
installs. Past it, no copy is tried. The copies also share one request's budget, two minutes and D-69's 300 pages,
judged before each install and before each page is stored, a store's pages included, since one large install can use a whole request by
itself; that keeps the request ending with the refusal rather than being cut off. If the budget runs out part way,
the installs not yet copied are counted with those that get none, and nothing moves unless a person has
acknowledged those counts; the refusal says the copies did not fit. Copies already taken keep their ordinary end. A listed app's installs (K-65 gives them none) and those on an earlier major's
script get none either. When the version changes the database, the promote is refused, with nothing changed,
until a person acknowledges how many installs in how many teams go without a copy: `acknowledge.noCopy`, or
`--no-copy <installs>:<teams>` in the CLI. It gives counts only, so it names no team. Counts above what the release migrates at all are refused, so it is never a yes in advance, and the audit row records what was acknowledged beside what was counted. It is bound to the review
like the others, asks again if either count grows, and is taken only from a person's sign-in. The promote's
answer and its audit row say it afterwards. A version that leaves the database alone is not asked about.

**A person may release without a copy.** `acknowledge.withoutCopy`, `--without-copy` in the CLI. It is open to
whoever may acknowledge the database change, and to nobody else. It acknowledges nothing but the missing copy:
the migration itself is still acknowledged against its review. It is recorded on the promote's audit row, with
who gave it, beside the other acknowledgements. An automatic release never carries it, so a release from CI
whose copy fails is red.

**Only a version that changes the database is copied for.** That is judged against the code each install
runs, never against the version its record names. A record that stayed behind would make every release look
like a database change. A prod channel that moved ahead of a failed serve would hide a real one. A running version that
cannot be read counts as another database, since nothing says the data would be left as it is.

**A version that would be refused gets no copy.** Every gate the promote has is asked first, and asked again
by the promote itself, since copying takes time and something may have changed meanwhile.

**The copy is a backup in the platform's store**: paged, sealed per person, and restorable at any size into
the install it came from or another of the team's. Two kinds of install keep the fork K-33's order took, now
before the serve: one pinned to a jurisdiction, whose data may not enter the platform's global bucket
(K-32), and one on a control plane that has no backup store.

**It is kept for 30 days, and that end belongs to this copy alone.** It is filed before the first page of the
copy is stored, so a copy cut off half-way goes too. A backup a person took, and the copy a reap leaves, have
no end and are never reached by the pass that deletes ended copies. Their rule is the window an operator
chooses (#557).

## What does not change

- **The point-in-time bookmark** K-33 takes right before an install migrates stays the first-hours
  backout. It also covers what this copy cannot: the writes between the copy and the migration.
- **A listed app's installs get no copy at a release** (K-65). They got none before. Since the amendment of
  2026-12-26 a release that changes their database is refused until a person acknowledges that, in counts.
- **An embedded app**, whose code is the host's own and not served in place, keeps the host's snapshot. It is
  taken in the same act that moves the channel, so a failure leaves the channel moved; it carries no
  production team's data, and stays as it is.
- Attachments are not in the copy, as they are in no backup.

## Why

**A safety copy taken after the fact is not one.** It exists for the release that goes wrong, and the old
order took it through the code of that release, or through none. When it failed, the only honest message was
that the version was live and no copy existed.

**Refusing is the cheap mistake.** A release that waits an hour costs an hour. One that loses data with no
copy costs the data. The person who cannot wait has a way through, and the record says they took it.

**A fork cannot be what a large install falls back to.** It lives in the app's own script, is written by the
app's running code, and comes back only through a single file that a large install does not fit in. It also
counts as one more scope for every pass that visits them. A backup has none of those limits and costs only its
storage.

## What it costs

A release that changes the database takes longer, by the time it takes to copy each install in turn. A scope
store past one request's budget (300 pages or 20 seconds, D-69) cannot be copied inside the promote, so the
release is refused and goes on only without a copy. Moving the copies to a job is the next step, when an app
needs it.

An install that is in use is copied while it is used. The copy is true at one moment and the app is not
stopped for it
([how](../architecture/preview-and-snapshots.md)). The copy is read by the code the install **runs**, so an
app built on adapter-cloudflare 0.278.0 or older can still be refused when it is busy: every copy of an app
with a unique index on an expression, or of one that keeps rewriting more than one read carries, needed a
quiet moment. A rebuild on a later version that leaves the database alone, so that both versions have the same
migration digest, is released without a copy, and the release after it is copied. A version the platform holds
no migration list for never has the digest of another, so its rebuild is copied for as well.
