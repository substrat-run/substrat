---
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

Deleting an app also deletes the scripts named after its slug (its serving script and each earlier major's), once nothing can need them, so the same slug can be pushed and promoted again; a promote that still meets such a script is refused with a 409 that says why.
