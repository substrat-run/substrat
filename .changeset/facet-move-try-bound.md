---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

A scope move into a facet no longer tries for ever. A move whose target would not fit one object (1.8 times the scope's database size, against the object limit) is refused when asked, as `too-large` with the figures, and stopped if its wake finds it over the limit. A move that failed three tries that copied stops by itself, and a try that copied nothing does not count. A stopped move keeps the scope whole and served by its own object, with no copy left in the facet. Its registration says why, with the scope's rows and size, and what a person can do. The wave's progress shows it as `stopped`, and asking again starts the count afresh.
