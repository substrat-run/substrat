---
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

The wire walk skips a version that has no stored manifest (`no-manifest`) and names it, instead of reporting it as a failure on every pass.
