---
'@substrat-run/control-plane': patch
---

The control plane no longer builds a client for a `VERTICAL_*` service binding: no config binds one, and every call to an app goes through the dispatch namespace's signed client.
