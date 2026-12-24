---
'@substrat-run/kernel': patch
---

A delivery broker's wake reads rows for its pending work, not its history: the prune, the next wake, the state read and the relay's settled rows are each found by an index instead of a walk over every message and delivery it keeps for a day. A broker opened before stamps its rows once.
