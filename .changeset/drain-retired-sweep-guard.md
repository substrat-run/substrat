---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/adapter-cloudflare": minor
---

The drain is retired (`DELIVERY_DRAIN_RETIRED`) only for a scope whose running version was recorded at push as handing a sweeper's report to the delivery broker: `platformBrokerSweepHandOff` on the stored manifest, decided from the bundle by `platformBrokerSweepHandOffDecision` (it carries `PLATFORM_BROKER_SWEEP_HANDOFF_MARK`, adapter-cloudflare 0.255.0 and later), and read by the host's new `scopeLeavesDrain`. A version pushed before the record, or built on an older adapter, keeps the drain.
