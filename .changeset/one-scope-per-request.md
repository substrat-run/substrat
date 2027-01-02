---
'@substrat-run/control-plane-api': patch
---

A request to provision a child or a sibling scope makes one scope however often the platform runs it: the scope's id follows from the request. A request run again whose scope was suspended since is settled as done, and one whose scope was archived since as failed, with the scope's id; neither scope is set up again. A request for a child scope that runs on another script than its parent stays pending and says so, until both run on one.
