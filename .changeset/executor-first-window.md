---
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/contract-tests': patch
---

An executor drain reads the last day's events for first attempts and walks every kept event once a day, and finds due retries through a new partial index on the delivery journal, so an idle scope's drain no longer reads more as its history grows.
