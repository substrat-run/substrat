---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/vertical-host": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/router": patch
"@substrat-run/control-plane": patch
---

A connector call role for a whole connection (`sweep-connection`, #3376): a vertical-defined connector may define `sweepConnection`, which reads the provider once for every bound scope and answers what each scope lands; the platform lands it in each scope's own deployment. Used only when each connection is swept from its own alarm (`CONNECTOR_SWEEP_OWNER=connection`, off by default).
