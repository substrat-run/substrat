---
'@substrat-run/cli': patch
---

`substrat serve` says plainly when the entry answers un-routed requests from a different node than `DEV_NODE_*`, instead of every request answering 503 after a configure that said 200.
