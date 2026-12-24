---
'@substrat-run/control-plane': patch
---

`REFUSE_OLD_SPELLINGS=on` makes the control plane refuse a push that still writes a spelling the one dependency replaces (D-89, Q5). Unset, the default: such a push is warned with the exact replacement and still publishes.
