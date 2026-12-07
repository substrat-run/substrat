---
'@substrat-run/control-plane-api': minor
'@substrat-run/connector-scrive': minor
'@substrat-run/control-plane': patch
---

A first-party connector's state can travel in the call instead of beside it, the state half of a hop (D-73, #3377). `withCarriedState` carries the rows a connector names, holds a lease on a call that writes (a routed delivery that finds it held is deferred, spending no attempt), and applies only the writes the call may make, fenced on that lease. A connection's state gains `putFenced`. Scrive's dispatch, activity read and reconcile serve the ledger their call carries and answer their writes when no live ledger is handed (`scriveCallState` names the rows), and the control plane carries it behind `CONNECTOR_STATE_IN_CALL=scrive`, which no environment sets. Off, the ledger is handed live, as before.
