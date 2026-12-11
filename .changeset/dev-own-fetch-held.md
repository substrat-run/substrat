---
'@substrat-run/cli': minor
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': patch
---

- `substrat dev` and `substrat serve` refuse a call to a host `substrat.outbound` does not declare, as the platform does; `--any-outbound` sends it for that run.
- `contracts` exports `undeclaredOutboundRefusal` and `EGRESS_HEADER`, the refusal a local run answers with.
- The local connector hold answers with the shared refusal; nothing changes in what it says.
