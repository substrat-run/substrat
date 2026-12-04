---
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
"@substrat-run/router": patch
---

Let the control plane and router send store envelope v2 with their signed `platform` and `app` actors for an exact rebuilt store script. `STORE_PLATFORM_ENVELOPE_V2_SCRIPT` and `STORE_CALLER_ENVELOPE_V2_SCRIPT` are independent opt-ins. All scripts use v1 by default.
