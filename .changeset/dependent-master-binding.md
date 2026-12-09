---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

Installing an app that takes its people from another app of the team (K-63) binds it to the team's install of that app. The control plane's new `POST /tenants/:t/scopes/:s/people-master` reads the running version's `people` master and, when the team has exactly one live install of it, records it as the app's peer binding for the master, so the person question keeps reaching that install after a second one is added, and refuses rather than moving to another when it goes away. No install, several, or a binding already held writes nothing, and the answer (`peopleMasterBinding` in contracts) says which. The dashboard's install and resume end with a **Bind where its people come from** step that calls it, and an unbound app still installs.
