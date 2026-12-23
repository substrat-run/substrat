---
'@substrat-run/control-plane': patch
---

`WAITED_DEPLOYS=refuse` retires the waited-for deploy (D-66); unset, the deploy route builds while its caller waits, as before.
