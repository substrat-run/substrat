---
'@substrat-run/adapter-cloudflare': patch
---

A scope's move into a facet pauses at every boundary of its last stage too (after the last page, after each change batch, before the load and after it), records each boundary before it asks the budget, and copies again from the start when a wake evicted between a step and its record left the target further on. One try copies again from the start at most three times (a write landing after each final batch), counted across its pauses, then fails with that reason. Behind the move switch, which is off everywhere.
