---
"@substrat-run/contracts": minor
"@substrat-run/control-plane": patch
---

A script-side lake writer can have its batch sealed by the platform (K-74). The control plane's `LakeSealerCalls` entrypoint seals one scope's personal-data payloads with the directory's subject keys, for an app listed in `DELIVERY_BROKER_LAKE_WRITER_APPS` (exact app IDs, off by default). Contracts gain `LakeSealerCallsBinding`, `LakeSealAnswer` and the binding's names.
