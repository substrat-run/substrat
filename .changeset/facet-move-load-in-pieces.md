---
'@substrat-run/adapter-cloudflare': patch
---

A scope's move into a facet loads the facet in bounded steps (at most 5000 rows a step, foreign keys checked per table before the load is done), each paused at and continued across wakes, so a scope's load no longer has to fit in one request. The facet serves nothing until the last step, and the wipe of a copy left in the facet reaches a load left part done. Behind the move switch, which is off everywhere.
