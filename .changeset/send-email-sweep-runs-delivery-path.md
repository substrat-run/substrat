---
"@substrat-run/control-plane": patch
"@substrat-run/control-plane-api": patch
---

Record whether a broker kick or the ordinary drain settled a sent `send-email` intent or a landed
`sweep-runs` intent in broker-live mode, and count both in the staff delivery-readiness read.
