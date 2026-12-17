---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

The directory lake can carry the admin log's whole archive (K-70). With the archive switched on, each admin row ships beside its projection with the whole row sealed under its owner's archive key. `shredAdminArchive` destroys one owner's key for good.
