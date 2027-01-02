---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

kernel, adapter-cloudflare, adapter-sqlite: a scope whose queued calls to another app are its delivery broker's hands the ones it already holds to the broker as it goes live, instead of leaving them to the drain (`seedIntentSql`).
contracts, control-plane-api: a push records that a version does so (`platformBrokerPeerHandOver`, read from `PLATFORM_BROKER_PEER_HANDOVER_MARK`), and a drain told to leave such calls to the broker leaves them in a scope near the pending cap too.
adapter-cloudflare: `handsPeerCallsOver` reads the record for the version a scope runs.
