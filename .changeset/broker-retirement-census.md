---
'@substrat-run/adapter-cloudflare': minor
---

`CloudflareScopeHost.brokerRetirementVerdict(scope)` says where a scope stands for leaving the drain (K-74, #3473): `exempt`, `unreadable`, `withoutBroker`, `withoutSweepHandOff` or `leaves`. `scopeSupportsTenantBrokerRollout` and `scopeLeavesDrain` now read it, unchanged in what they answer.
