---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

A contract binding now admits the install it binds. The directory records the contracts a binding was made for on its peer-binding row (`contracts`, read back by `peerBinding`), and `HostAdmin.contractBindingsTo` reads the live bindings to an install. Every reconcile and provision carries that list, an empty one included, and the install's deployment converges its bound markers on it (`applyContractBindings`): a marker for each listed install, every other tombstoned, each bound contract's offered keys seated for the calling app. `/internal/provision` and `/internal/reconcile` take `contractBindings` and answer what they did. The contract-bindings route writes the contracts onto a row already held to the same install, and it and a move on the peers panel reconcile the installs they touch at once, answering `seated` per binding. An install's receipt keeps the list its reconcile delivered (`Scope.boundShapes.contracts`, compared with the new `HostAdmin.contractBindingTargets`), so the sweep reconciles one whose bindings moved while it could not be told. `setPeerBinding` with an empty `contracts` records none, and picking an install on the peers panel binds the contracts the app uses and that install offers. `peerGrantsStatus` counts a bound contract's keys. The retire guard and the push check read the install a row names and the contracts it carries. A use is bound to one install: picking another app's install on the panel takes the contracts it offers off the row that held them, and `contract-bindings` refuses (`binding_held`) a contract another install already holds. `setPeerBinding` takes `keepHeld`, which refuses (`conflict`) to move a row that names another install, in the write's own transaction; the contract-bindings route passes it, so two binds at once keep the first.
