---
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/router': patch
'@substrat-run/control-plane': patch
---

The K-67 store settings (`STORE_CALLER_ENVELOPE_V2_SCRIPT`, `STORE_PLATFORM_ENVELOPE_V2_SCRIPT`, `STORE_ENVELOPE_MIN_SCRIPT`) also take `all`, selecting every store script; one exact script name stays the canary form.
