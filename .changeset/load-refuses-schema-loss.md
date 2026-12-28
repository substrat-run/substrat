---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

A load (a restore, an import, a copy or a move) checks the dump before anything is dropped. A dump with no word about a module table's indexes and triggers, or one naming an index or trigger a load cannot put back, is refused with the names. A copy for trying (a fork, a preview, a snapshot) goes ahead past a trigger that writes, which a load does not put back, and names it: a fork in its answer and its import's admin row, a snapshot in its answer, a preview in its notes. A restore into a live primary scope and a dashboard import still refuse. A governed restore, a held backup's restore among them, can go ahead with `acceptSchemaLoss: { reason }`, which the admin row records, and the admin row also names what the scope held that the dump does not. A masked pull judges a unique index the way its columns compare (BINARY, NOCASE, RTRIM), and makes plain one under a collation it cannot follow. An app's object read for an older export pages by rowid, has a deadline, and throws on any failure but a refusal of the query.
