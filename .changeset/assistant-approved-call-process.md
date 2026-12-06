---
'@substrat-run/engine-assistant': minor
---

An approved tool call is a process (Track C): `resolveApproval` starts `assistant-tool-call`, which holds the entity the call addresses and runs it as the approver, re-checked. New `claimApproved` / `assistant/claim-approved`, and the host handler `assistantToolCallJob` at `@substrat-run/engine-assistant/process`. Behaviour change: while that hold stands, a host's own claim-then-run of the approved operation is refused (`entity_held`) on the entity it writes, so a host runs approved calls by registering `assistantToolCallJob`. An approval made through a delegated or impersonated session is refused (`process_start_not_own`). Its `@substrat-run/kernel` peer floor rises to `>=0.245.0`, the first kernel with process v0.
