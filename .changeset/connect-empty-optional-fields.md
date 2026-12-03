---
"@substrat-run/contracts": patch
"@substrat-run/control-plane": patch
"@substrat-run/control-plane-api": patch
"@substrat-run/dashboard": patch
---

A connector whose every field is optional can now be connected with them all left empty, instead of
being refused as an empty secret. The Connect form no longer shows "(optional)" twice when a field's
label already says it.
