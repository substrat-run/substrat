---
"@substrat-run/control-plane-api": minor
---

D-94: an app built for one scope (`builtForScope`) binds to that scope only. `contractBindingPlan` takes the app's `builtForScope` as a required third argument and refuses another host with `built_for_another_scope`, and every peer-binding write refuses to make, move or clear such an app's binding to any other scope.
