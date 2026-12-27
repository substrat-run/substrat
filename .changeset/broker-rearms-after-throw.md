---
'@substrat-run/adapter-cloudflare': patch
---

A delivery broker whose pass throws still re-arms its alarm, after a wait that doubles from two seconds to five minutes, instead of staying unset until the next handoff. The count of failed passes is kept in storage on the failure path only, so it survives an eviction between tries. The throw is still thrown, and a pass that runs through arms as before, reading and writing nothing more.
