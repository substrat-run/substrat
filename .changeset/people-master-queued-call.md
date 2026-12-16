---
"@substrat-run/control-plane-api": minor
---

A peer call a module queues to its people master is refused, as the router refuses one it places, when the control plane is switched to enforce the people binding (`peopleMasterBinding: 'enforce'` on `peerInvokeHandler`, `PEOPLE_MASTER_BINDING=enforce`): until the tenant binds the master as one, the drain settles the call refused rather than placing it. Off by default.
