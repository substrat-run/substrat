---
'@substrat-run/contracts': minor
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': patch
---

A store's settings rows that a restore, a move or a copy stages are held to the rules a written document is held to (D-100). `storeSettingsRowsRefusal(tables)` judges the `_substrat_settings` rows among a page's tables: exactly the columns `namespace` and `document`, each namespace a label `[a-z][a-z0-9-]{0,31}`, each document one `checkSettingsDocument` accepts. The kernel's `callReservedStoreOperation` refuses a `substrat.stage-page` that breaks them before it is signed (`validation_failed`); both hosts refuse a dump whose stores break them before anything is loaded, naming the store and the namespace; and the control plane refuses a restore, an uploaded dump's or a backup's, on the route and in a store job alike, at the page that breaks them, before it is staged and with nothing committed (422, naming the store and the namespace). A store call the platform's caller refuses before it is signed (`validation_failed`) is a 422 naming the scope store, so a snapshot's store job fails at once rather than retrying the same page. The scope-store contract suite holds every host to it.
