---
'@substrat-run/kernel': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/contract-tests': patch
---

Where the app did not answer a move's load, the copy it was to load stays on record until the move's lease is over. The next move can begin at once.
