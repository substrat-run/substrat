---
'@substrat-run/control-plane': patch
'@substrat-run/control-plane-api': patch
---

The control plane no longer builds a client for a `VERTICAL_*` service binding: no config binds one, and every call to an app goes through the dispatch namespace's signed client. It says outright that its scopes live in the apps' deployments (`delegatesToVerticals`), so a storage reading for a scope no deployment resolves still fails for that scope.
