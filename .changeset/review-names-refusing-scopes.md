---
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane-client": patch
"@substrat-run/cli": patch
---

`substrat promote --review-only` names the scopes that refuse the version's roles, with the refusal, before a promote is tried. The promote-impact read answers it only when asked (`?roles=1`).
