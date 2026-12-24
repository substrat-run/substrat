---
id: K-85
date: 2026-12-24
layer: kernel
title: "Part of a scope may need a second key, which every read asks for beneath it"
status: accepted
aliases: []
amends: ["K-2"]
tracking: ["#4855"]
---

# K-85 — Part of a scope may need a second key, which every read asks for beneath it

> **Decided by the owner on 2026-12-24:** yes to all ten questions in #4855, built as recommended there.

**An entity may be marked with a key that is then needed on it, and on everything beneath it, as
well as the key a check asks for.** `ctx.requireKey(entity, key)` sets the mark, and
`ctx.releaseKey(entity, key)` takes it away. A check of any key on an entity at or below a mark is
allowed only when the caller holds that key, and also holds the marked key on the marked entity.
The second key is judged the way any check is judged, so a role at the scope, a grant on the marked
entity or on one above it, an org, a delegation's ceiling and a peer's bound all count. An entity
with marks above it at several depths needs each of them. Beneath means the `parent` edges
`ctx.link` writes, followed upward with no depth limit. A walk of more than 1 000 entities is
refused, never treated as having no mark.

**A mark adds a requirement. It does not deny.** K-2 holds: there is no negative grant, and a key
nobody holds is still refused because nobody holds it. A mark cannot take away a key from a person
who holds the second key as well. A caller who does not hold the second key sees the entity as one
they cannot read. The refusal names the missing key (`requires` on the decision), so a screen can say
what is missing. It names the marked entity only when that is the entity the caller checked: a mark
above it is on an entity the caller is fenced from, and its id would tell them it exists. The
message a 403 carries names the key alone.

**Moving something off a marked part needs the mark's key, as releasing the mark does.** A move takes
the mark away from everything moved, so `ctx.relink` refuses a caller who does not pass every mark on
or above `from`, whatever the operation checked; that includes moving a folder above a marked file.
A caller who passes them moves as before. Moving something INTO a marked part (`ctx.link`, or
`relink`'s `to`) asks nothing more of the kernel: it only adds a requirement, so it can narrow who
reads the entity and never widen it, and the operation checks what writing there needs, as for any
move. `link` and `relink` are the only ways a `parent` edge changes; module SQL cannot write the
tuple table. After either, the invocation judges its fence again at its next check, and until then
every mark fences.

**Only a caller who holds the marked key on the entity may mark or release it.** A key reserved to a
system principal cannot be a mark. Marking writes no event. A mark is a tuple in the scope's own
tuple table (`requires:<type>:<id>`, `required-key`, `granted:<key>`). Releasing a mark leaves a
tombstone (K-21), so the reason a past check was refused can still be found. No table, column or
migration is added.

**Every way the kernel reads asks for the second key:**

- `ctx.check` with an entity, and so every operation, every peer call and every MCP tool, since all
  of them run through operations.
- `ctx.page` and `ctx.search` leave out the rows on or beneath a mark the caller does not pass.
  Which marks those are is decided at the invocation's first check. Before it, every mark fences.
  The totals count the same rows.
- `ctx.grantedEntities` answers a caller who holds the key at the scope, while a mark fences them,
  with `incomplete` (`reason: 'requirement'`) instead of `all`.
- `ctx.grant` and `ctx.revoke` re-check the caller on the entity, so a caller fenced from it cannot
  share it. Granting the marked key on the marked entity is how a person is let in.
- Attachments: list, open, upload and the scope-wide attachment search.
- `readScopeTimeline` and `readScopeHistory` leave out the events about entities on or beneath a
  mark the caller does not pass. `readTimeline` and `readHistory` take one entity, which the caller
  checks first.
- Live reads: a subscriber is sent no frame about a row beneath a mark they do not pass, on the
  plain feed and on the checked and vouched ones.

A system principal and a platform override are not fenced, as they are not refused by a check.

**An entity with no mark above it behaves exactly as before**, and so does a scope with no mark: one
indexed lookup tells the evaluator there is none, and it asks nothing more.

## What does not change

- A module's own `ctx.sql` is raw. A module that checks a key at the scope and then reads rows with
  its own SQL reads what it selects, mark or no mark, as it does today with entity grants. The
  module checks the entity, or reads through `ctx.page` and `ctx.search`.
- A capability link is judged through its minter's check, so a link reaches no further than its
  minter does.
- What an event's payload carries is the module's. The scope-wide walks leave out an event by the
  entity it is about. An event about an open entity whose payload copies fields of a marked one still
  shows, so a module does not put a marked entity's data in another entity's event.
- A consumer runs as a system principal, which no mark fences. A consumer that projects a marked
  entity's rows into a module table of its own makes them as readable as that table is. The module
  keys that table to the marked entity and reads it through a check, or leaves the rows out.
- `ctx.grantedEntities` answers `incomplete` for every entity type the caller is fenced for once any
  mark fences them, including a type never beneath a mark. That is safe, and the module then checks
  each row. Narrowing it to the types a mark can be above can come later.
- In a scope with marks, each check with an entity walks its ancestors (up to 1 000), not cached
  between checks of one invocation. That is cheap for a folder tree; a large scope is measured first.

## Why

**An added requirement, not a deny.** A negative grant would need an order of precedence between
an allow and a deny, which K-2 deliberately does not have. An added requirement only asks for one
more allow, judged by the same rules, so nothing in the algebra changes and every existing proof
still means what it meant. It is also what the issue asks for: a part of a scope that needs a key
beyond the one that opens the rest.

**Stored as a tuple, not in a table of its own.** The tuple table is already where both adapters
look for everything a check rests on, already has tombstones and the spine's drift gate, and is read
by the same reader the evaluator is given. A new table would have needed DDL in both adapters and a
migration in every scope.

**Fenced in the readers, not only at the check.** `ctx.page`, `ctx.search` and the scope-wide walks
run after one scope-wide check, so a check alone would have left every list open. The fence is a SQL
predicate over the same `parent` edges, computed once per invocation, so a list is still one query.
Without it, the attachment search handed a caller holding the key at the scope a file beneath a mark;
the shared suite found that before this was built.
