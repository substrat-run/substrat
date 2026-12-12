---
'@substrat-run/contracts': minor
'@substrat-run/model-providers': minor
'@substrat-run/control-plane': patch
'@substrat-run/vertical-egress': patch
---

The model gate's door and its exit (D-97, D-88, K-80), behind `MODEL_GATE`, off by default. Contracts add the control plane's door for the gate (`ModelGateCallsBinding` on `MODEL_GATE_CALLS_ENTRYPOINT`, with `modelGateScope`, `modelGateRecordAnswer` and `modelBudgetFigure`: the standing figure beside a raise and its end), the default daily figure `MODEL_GATE_DAILY_BYTES_DEFAULT` (4 GB), and an `unavailable` refusal (503) for a gate that cannot reach the budget or the directory, told from `not-offered` by its code. `listCostAtUnitRate` prices a quantity from a rate the caller already holds.
The control plane's `ModelGateCalls` entrypoint answers a claimed scope (on record as the app's, active, in an active tenant, with its jurisdiction and the payer's serving hold), records one parsed line per call under the gate's request id followed by the serving ceiling's check, and answers a `(tenant, app)`'s daily figures: the standing figure, and a raise until its end (no figures are held yet).
The exit's `ModelGate` entrypoint embeds through Workers AI's `ai` binding after the `ModelBudget` object, one per `(tenant, app)`, has checked the scope, its jurisdiction, the hold and the day's bytes on its own clock and reserved the call's bytes. After the answer the gate offers the ledger line once under its request id and settles; a line the control plane did not take rides in the settle, and the budget object keeps it, at most 1,000, until an admit or its alarm records it. The record is bounded at 10 s so the settle always runs.
