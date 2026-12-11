---
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

A mail an app asks for is claimed before it is sent, so two drains holding the same request no longer send it twice, and a send whose settle was lost is settled instead of repeated.
