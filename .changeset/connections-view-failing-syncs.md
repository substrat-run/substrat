---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/contract-tests": minor
---

The connections view also shows a connection whose syncs keep failing (`syncFailing` on `GET /connections/health`), judged as `GET /failing-syncs` judges it; both read the sweep record through the new `HostAdmin.listConnectorSweepStreaks`, which judges at most 500 connections and says when there were more.
