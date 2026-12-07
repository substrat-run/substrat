---
id: D-45
date: 2026-08-08
layer: plan
title: "Subject erasure is scoped to the stores that exist: the spine is redacted,…"
status: accepted
aliases: []
twin: K-37   # restates the same decision — collapse candidate
tracking: ["#37", "#493", "#40", "#36"]
---
# D-45 — Subject erasure is scoped to the stores that exist: the spine is redacted,…

> **The deferred hook is built (#2068, K-46); the decision stands.** "Vertical tables untouched"
> was limit 2 when this was decided. A module's own tables are now reached by declaration
> (`erasure: { subjects }` beside `erasable`) or by the module's `onSubjectErased` hook, in the
> same transaction as the spine redaction and before the key. An entity that declares neither
> is still unreached, and every receipt names it. kernel-design §13.1 has the current limits.

> **A finding the code has since overtaken (#1527); the decision stands.** "The lake is not there" was true on
> 2026-08-08 and is not true now. The control plane's sweep ships each scope's outbox to
> Pipelines → Iceberg in production (#1334, #1413, #1485, #1498, #1517, #1522). The lake did
> **not** inherit the mechanism. The drain ships payloads unsealed, so an erasure after an
> event drained does not reach its lake copy. That is limit 6 in kernel-design §13.1. Since
> #3464 the drain seals them under each subject's key unless `LAKE_PAYLOAD_SEAL` is `off`
> (sealing became its default on 2026-12-07), so a shred reaches what it sealed; rows shipped in
> the clear before then stay unsealed. The row below keeps the text as decided.

**Subject erasure is scoped to the stores that exist: the spine is redacted, platform-retained copies are crypto-shredded, and the keys sit in the directory** ([#37](https://github.com/substrat-run/substrat/issues/37); K-37 is the kernel-side twin; implements §5.3's crypto-shredding sentence and answers kernel open question 17's spine half). §5.3 promised "PII tokenized/encrypted per-subject with crypto-shredding for erasure" and the contracts package enforced its precondition totally — `piiClass` requires a `subjectId`, message and all — while `packages/` contained no key store, no shred, and no cipher. Two findings shaped what was actually built. **The lake is not there**: `_substrat_outbox.drained_at` is still dead (K-24 built the Tier-2 sink for the ACCESS log only), so the "immutable lake" §5.3's GDPR sentence is about does not exist, and building the mechanism for it would have been building against an absent store. **The un-deletable copies that DO exist are last week's work** — the reap backup (#493), the stored dumps (#40), the tenant export (#36) — all full-fidelity by deliberate design, and therefore all unreachable by a `DELETE`. So: erase in Tier 1 by redaction (mutable store, ordinary UPDATE, envelope kept), erase in every retained copy by destroying a per-subject key that sealed it on the way out, and let the Tier-2 drain inherit the same seam when it is built. Staff-triggered, audited in both logs, and NOT self-service — a builder forwards the DSAR, the platform executes it and returns a receipt (hosting-and-certification.md §3's shared-responsibility line, "we provide extraction, they define scope")

## Why

The decision worth recording is **where the honesty lives**. This is the second compliance mechanism in a fortnight (#36 was the first) whose value depends less on the code than on the limits published beside it, and the issue said so in advance: *"That's a real Article 17 scenario. Don't promise it."* So five limits ship as documentation, not as backlog — one subject per event, vertical tables untouched, copies already handed out, the PITR window, and a directory restore resurrecting a key. Each is the kind of thing a buyer's auditor finds in year two if we do not say it in month one, and §7.8's lesson is that this field has already trained them to disbelieve the claim. Deferred deliberately: the `onSubjectErased` module hook that would bring a vertical's own tables inside the guarantee — it is a new module-facing contract governed by D-28 from its first line, and it deserves its own issue rather than a corner of this one
