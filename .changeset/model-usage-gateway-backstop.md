---
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

A model call a vertical never reports can be metered from AI Gateway's count (#3322), behind `MODEL_USAGE_BACKSTOP`, which no environment sets. With it on, the model reconciliation records each `gateway-only` day of a (tenant, scope, model) as one ledger line: the gateway's input and output tokens, priced from the platform's rate card under the scope's own vertical (`runModelReconciliationPass`'s new `backstop`). Only a (tenant, scope) day with no ledger line for any model is counted, read again just before the write, and the drain drops a line that arrives for a scope-day already counted this way (`modelUsageHandler`'s new `backstop`), so no call is counted twice. The platform's own model callers, the dashboard's AI explanations and Ask among them, are never counted (`PLATFORM_MODEL_VERTICALS`). Only Workers AI is billed this way; a rate with tiers records the line unpriced. Off, a gap is only filed, as before.
