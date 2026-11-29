---
'@substrat-run/contracts': minor
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/cli': patch
---

Every table walk leaves out the tables a runtime keeps for itself: `_cf_*` and now `_litestream_*`, which celld adds to every Durable Object and Litestream to a replicated SQLite file (#3499). They are not listed, counted, dumped, loaded, dropped or measured by the data-loss fence. A migration or `ctx.sql` statement creating a table under either prefix is refused. contracts exports `isRuntimeTable` and `RUNTIME_TABLE_PREFIXES`.
