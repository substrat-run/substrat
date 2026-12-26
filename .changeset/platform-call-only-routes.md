---
"@substrat-run/vertical-host": patch
"@substrat-run/contracts": patch
"@substrat-run/control-plane-api": patch
---

The routes the control plane calls that make several scope calls, run the app's own function or reach no scope method (the delivery broker's dead letter and queue and their moves, the owner seat's claim link and hand-over, a preview's recorded service accounts, a platform contract, a connector's invoke, a snapshot, a staff read, provision, environment seat, reconcile, the attachment sweep, a person's erasure, a scope's move into a facet with its withdrawal and rollback, a member's invitation, another app's events delivered, a scope's connector grants, the outbox prune, the delivery refill and a copy's carried service accounts) ask for the platform's verified caller when the signed platform switch is on. Off, which is the default, they answer as before. With the switch on and no platform keys, the app's log says so once. With the switch on, a nonce store that fails on one of these routes is answered as the store's fault (503, which the control plane resends) rather than as a refused caller; every other route is served as before.
