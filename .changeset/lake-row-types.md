---
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/contract-tests': patch
---

A row that does not fit a column of the lake's stream stays in the outbox and is counted, and the rows around it ship. The stream dropped it without an error, and it was then marked as shipped. A lake sink may answer `refused`: the rows it left out of the batch.
