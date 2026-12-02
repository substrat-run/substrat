---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/connector-scrive': minor
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane': patch
---

The connector call contract has a `reconcile` role: one of a connector's own records read against the provider and landed in the one scope that record names, scoped like a sweep (#3377). Scrive's return path (the sweep, the callback, an explicit reconcile) is now such calls, one per dispatch ledger row: the connector is handed a `ScriveReturnDoor` (its ledger and the platform's `reconcile`) and no opener, and `runScriveCall` serves `reconcile` with the ledger and that scope's doors handed beside it. `firstPartyReturnDoor` in `@substrat-run/control-plane-api` opens the connection where the row says and refuses one it cannot open before the provider is asked; `scriveReturnCalls` is what it serves Scrive through. `reconcileScriveDispatch(door, instanceId)`, `sweepScriveReconciliations(door)` and `handleScriveCallback(door, ref)` no longer take `{ baseUrl }`: the call carries it. A vertical-defined connector refuses a `reconcile` call. What a signer, a sweep and a callback see is unchanged.
