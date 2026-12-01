---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/connector-bolagsverket": patch
---

A connector call's failed answer (`connectorCallResponse`, `ok: false`) may carry the failure's HTTP `status`, its `origin` (who refused, #841) and, for the platform's own refusal, its taxonomy `code` — all optional, so an answer without them reads as before. `ConnectorCallFailed` in `@substrat-run/control-plane-api` rebuilds such an answer as the error the drain reads, and `attributeFailure` takes the origin it carries at its word. Bolagsverket answers its failures this way instead of having its throw handed back in process, and its dispatch settles as it did (#3377).
