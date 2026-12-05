---
'@substrat-run/vertical-host': minor
---

`workerDoor` gains `storeCall(c, { mint, mintInput, binding, operation, input })`, K-64's store call for the common case (#3378): it runs the vertical's own mint operation (which calls `ctx.storeProof`) as the signed-in caller, then the host's store door on the routed scope as the same caller, which spends the proof, and answers what the store answered. A mint that answers anything but a proof for that binding and operation is refused before the store is reached.
