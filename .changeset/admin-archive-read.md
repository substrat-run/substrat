---
'@substrat-run/control-plane-api': minor
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane': patch
---

Staff can open one admin row's whole archive in the lake (`GET /directory-lake/admin-archive/:id`): the newest version's sealed copy only, or its projection with why it cannot be opened. An opening of the admin archive leaves its access row also when it throws.
