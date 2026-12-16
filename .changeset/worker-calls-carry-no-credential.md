---
'@substrat-run/vertical-host': minor
---

Breaking: `requestConnectUrl`, `mintConnectLink`, `revokeConnectLink`, `upsertConnection`, `bindConnection` and `unbindConnection` are removed, and `mailInAddress` only reads. Ask by writing from your operation instead (`requestConnect`, `requestConnectLink`, `requestConnectLinkRevoke`, `requestConnectCredential`, `requestConnectionBind`, `requestConnectionUnbind`, `requestMailInAddressChange` in `@substrat-run/kernel`). `listBindings`, `syncConnections`, `requestCheckout`, `listConnectLinks` and `mailInAddress` stay and no longer take `platformSecret`.
