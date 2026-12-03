---
"@substrat-run/control-plane": patch
"@substrat-run/control-plane-api": patch
---

Record whether a broker kick or the ordinary drain settled a `provision-sibling`, `provision-child`,
`archive-scope`, `provision-tenant` or `set-entitlements` intent in broker-live mode, and count them
in the staff delivery-readiness read.
