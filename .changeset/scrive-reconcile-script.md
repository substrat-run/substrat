---
'@substrat-run/connector-scrive': minor
'@substrat-run/control-plane': patch
---

connector-scripts.md §5.1: Scrive's reconcile as its own script, `substrat-connector-scrive` (`serveScriveScriptCall`, `SCRIVE_SCRIPT_ROLES`). It serves the reconcile alone, from what the call carries: the ledger row, the credential held to the binding the call carries, and the router's signed door, through which it records the signature and uploads the sealed PDF. Its peer floor rises to contracts 0.281.0 and kernel 0.222.0. Scrive's registration declares the script, and a reconcile goes there only where `REMOTE_CONNECTORS` names `scrive`, which no environment does.
