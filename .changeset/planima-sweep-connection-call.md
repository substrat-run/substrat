---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/connector-planima': minor
---

contracts: a first-party `sweep-connection` call may carry the deployment's `config` (#3377).
control-plane-api: `sweepFirstPartyConnection` makes `sweep-connection` contract calls, the bindings, their state and the configuration in the call (#3377).
connector-planima: `runPlanimaCall` serves `sweep-connection`, reading the provider host from the call's `config`; the kernel and contracts peer floor is now 0.217.0 (#3377).
