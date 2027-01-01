---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
---

A restore in place keeps the outcome of each platform request that ran after the backup was taken, so none runs twice, and announces that outcome to the app again.
