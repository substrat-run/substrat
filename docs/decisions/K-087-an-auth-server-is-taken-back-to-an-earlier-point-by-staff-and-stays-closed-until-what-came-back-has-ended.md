---
id: K-87
date: 2026-12-29
layer: kernel
title: "An auth server is taken back to an earlier point by staff, and stays closed until what came back has ended"
status: proposed
aliases: []
amends: ["K-33", "K-71"]
tracking: []
---

# K-87 — An auth server is taken back to an earlier point by staff, and stays closed until what came back has ended

> **Proposed on 2026-12-29. Awaiting the owner.** It amends two records.
> [K-33](./K-033-verticals-serve-in-place-from-one-stable-script-per-version-.md) gave every scope a rewind, which
> its tenant may ask for. An auth server gets a way of its own, and only the platform's staff may use it.
> [K-71](./K-071-the-hosted-issuer-partitions-its-people-by-person-and-prunes-what-expires.md) made the partition
> object. One object of that class now keeps, beside each auth server taken back, what the way back must not lose.

**An auth server can go back to an earlier point of its own data.** It is for settings, applications, passwords and
other rows that were changed by mistake. The whole object goes back at once, to a point it recorded itself, at
most 30 days old. It records one before a release changes its tables, once a day while it is in use, and when
staff ask.

**It does not bring back deleted people.** An auth server records when it last deleted somebody, and not why. A
point from before a deletion is refused, also when the deletion was itself the mistake, and nobody can override
that. An auth server that keeps its people in partitions is refused too, since several objects cannot go back
as one.

**Staff do it, in four steps.**

1. Suspend the auth server.
2. Take it back, saying why. A point that undoes the step is recorded first.
3. End everything that came back, three minutes later at the earliest.
4. Work through what is still to do, and unsuspend.

**It answers nobody between 2 and 3**, and neither unsuspend nor unarchive is possible. In that time it is moved to
no other version, since an older one may not know that it is closed. The control plane refuses to bind, adopt or
rebind it. It refuses a promote of the app too, for every install, unless staff name each open rewind by its id, which
is recorded with the promote. Staff do not move the control plane itself to another version in that time. No code
refuses that.

**Step 3 takes away again what was gone just before the rewind.** It is one transaction.

- Every session, token, code and link ends, and every waiting message is cancelled. Everyone signs in again.
- Whoever was shut out is shut out, with the same end, also under an older account with the same address. Whoever was no administrator is none. A client that was off,
  paused or removed is off.
- A password that was changed or removed since is cleared. That person sets a new one by mail, and everybody else
  keeps theirs. A linked sign-in account that was removed is removed.
- Whoever's address is another than just before is shut out, since the reset link would go to the older one. An
  administrator of the auth server corrects the address and lets them in.

Staff see the list first. They may name administrators and clients that stay, for when their removal was itself the
mistake. For passwords, accounts and addresses there is no such choice yet.

**Step 3 is refused if nobody who can sign in would be left to administer.** Staff name an administrator who stays,
or undo the rewind. If the undo is refused too, the auth server stays closed until staff decide what to do with it.

**Step 3 is refused too while nobody knows what became of a rewind.** What it clears does not come back, so staff
settle that first: they ask the auth server again until it answers.

**Staff finish within days, not weeks.** The point that undoes a rewind is refused once it is 30 days old. Then only
the end is left, and staff can still name an administrator who came back as one who stays.

**It stays closed where it cannot be sure.** If the keeper cannot be reached, it answers nobody, on purpose. If a
promote, with the rewind named, puts a version there that knows nothing of rewinds, the platform keeps it suspended.
That version can neither settle nor end, so the way out is to promote back to one that can.

**While it is closed it is not deleted in the ordinary way.** That takes a copy first, and a closed auth server gives
none. Staff end the rewind first, or delete it without a copy, which nothing can undo.

**What it does not cover, staff do by hand.** An app whose secret was rotated accepts the old secret again, and the
auth server uses the old secrets of its sign-in providers and its mail provider. Settings that were narrowed are wide
again: sign-up, the rules of each app, outside apps, delegations.

**Beside it, a keeper holds what must survive.** That is every point the auth server was ever taken back to, the points
that undo it, and lists of how things were just before. The lists name people, sign-in methods, clients and one-time
proofs by id, with states and times. They hold no name, password or secret. They hold a digest of each address, under a
random key that is kept with the lists. Lists and key go when step 3 is done. The keeper is deleted with the auth server.

**It is undone in the same way**, to the point step 2 recorded, under the same rules. After step 3 an undo is a rewind
like any other: whoever set a password or an address in between has it cleared, or is shut out, once more.

## Why

**A rewind that opens at once would be worse than the damage.** What was ended since the point would be
valid again. So the auth server closes itself and does not rely on the directory: the point carries a note,
restored data therefore has it, and the keeper says whether that point was ever used.

**The platform cannot do the rest by itself.** What the platform told the auth server since the point, or while it was
closed, is listed from the platform's log for staff to do again. What no log shows is listed as things to check.

**A copy to restore from was the other way.** It would hold credentials outside the object that owns them. The
provider's own history needs no copy.

**The cost** is about one small write a day for each auth server in use, and one object for each that was taken back.
