---
'@substrat-run/vertical-host': patch
---

Deprecate the exports that call up to the control plane with the platform credential and that no in-repo vertical uses (`requestConnectUrl`, the connect-link calls, the connection relays, `requestCheckout`, `mailInAddress`). They are removed in the next major.
