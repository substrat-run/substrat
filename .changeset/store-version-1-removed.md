---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/router": patch
"@substrat-run/control-plane": patch
---

The store envelope's version 1 is gone from the platform (K-67, W9): the router and the control plane sign every store call as version 2, and every store script is built with the entry's envelope minimum, so it refuses a validly signed version 1 call. `STORE_CALLER_ENVELOPE_V2_SCRIPT` (router), `STORE_PLATFORM_ENVELOPE_V2_SCRIPT` and `STORE_ENVELOPE_MIN_SCRIPT` (control plane) are no longer read. The store rebuild's fingerprint is the one the minimum gave at `all`, so no store script is rebuilt for this change. Removed: contracts' `storeSettingSelects`, control-plane-api's `envelopeV2Script` and `envelopeMinScript` options.
