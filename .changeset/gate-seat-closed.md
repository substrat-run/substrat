---
'@substrat-run/elements': minor
---

`<sub-auth-gate>` says what to do when the app's owner seat can only be claimed from the dashboard (`/api/me` answers `needs-setup` with no first sign-in open and no address reserved, #3723): "isn't set up yet — whoever installed it claims it by opening it from the dashboard". It no longer sends that visitor to the issuer, where a sign-in binds nobody. `SessionStore` marks that `signed-out` state `seatClosed`; the read itself is unchanged and tells an outsider nothing it did not.
