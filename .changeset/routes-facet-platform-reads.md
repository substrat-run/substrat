---
'@substrat-run/contracts': patch
'@substrat-run/vertical-host': minor
'@substrat-run/platform-host': minor
'@substrat-run/cli': patch
---

A route that runs in its facet can read from the platform: `door.platform` makes `listBindings`, `listOwnConnections`, `syncConnections`, `requestCheckout`, `listConnectLinks` and `mailInAddress` through the door handle, for the handle's tenant and the routed scope, with no credential. An older host answers that the call is not available. The refusal at build now points at `door.platform`.

A checkout's return urls are at most 5000 characters, as Stripe's Checkout Session holds them, and a unit amount at most 32, so no free string in the handle's call schemas is unbounded.
