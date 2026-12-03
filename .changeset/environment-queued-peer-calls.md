---
'@substrat-run/control-plane': patch
'@substrat-run/control-plane-api': minor
'@substrat-run/kernel': patch
---

A named environment's queued peer call (`peer-invoke`) can reach the same environment of the app it calls, placed through the router so the target runs as no install, and never production's install in its place. Off by default: the control plane lets it through only with `ENVIRONMENT_QUEUED_PEER_CALLS` set to `on` and its `PEER_CALLS` binding present (#3530 step 5).
