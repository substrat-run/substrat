---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

A load (a restore, an import, a copy or a move) checks the dump before anything is dropped. A dump with no word about a module table's indexes and triggers, or one naming an index or trigger a load cannot put back, is refused with the names. A copy for trying (a fork, a preview, a snapshot) goes ahead past a trigger that writes, which a load does not put back, and names it: a fork in its answer and its import's admin row, a snapshot in its answer, a preview in its notes. A restore into a live primary scope and a dashboard import still refuse that. A file a person uploads (a dashboard import, or `POST /tenants/:t/scopes/:s/restore`) that names none of the app's indexes, triggers and views, as every export before they were carried and every masked one, loads as it did before, and the load's answer names what was not put back; an app on an older build cannot name them, and the dashboard says that it cannot. The admin row records the reason, and names them for a scope this host holds itself. Platform staff can load any governed restore anyway, a held backup's restore among them, with `acceptSchemaLoss: { reason }`, which the admin row records; a tenant's credential asking for it is refused with 403. A load's admin row names what the host that wrote it held of the scope that the dump does not. An app's object read for an older export pages by rowid, has a deadline, and throws on any failure but a refusal of the query.
