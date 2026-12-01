---
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

The delivery broker's dataset setting is judged before either half takes it (#3628): `brokerDatasetReadiness` refuses a name that is not a dataset identifier or that another writer's dataset already uses, the control plane then neither binds nor reads it, and a trace's broker source says why. `pnpm lint:broker-dataset` holds `BROKER_ANALYTICS_DATASET` in `wrangler.jsonc` to the same rule in CI.
