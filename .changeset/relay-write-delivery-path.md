---
"@substrat-run/control-plane": patch
"@substrat-run/control-plane-api": patch
---

Record whether a broker kick or the ordinary drain applied a `connection-bind`, `connection-unbind`,
`connect-link-revoke` or `mail-in-address` intent in broker-live mode, and count them in the staff
delivery-readiness read.
