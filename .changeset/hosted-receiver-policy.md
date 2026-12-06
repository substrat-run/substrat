---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

The receiving app's broker applies the delivery policy each relayed import declares: a relayed event goes into its store under a subscription per import (attempts, backoff, order per key and dead letter), an undeclared one under the platform's policy, and the uploader writes each version's imports as `SUBSTRAT_BROKER_IMPORTS`. A relayed event carries its ordering key.
