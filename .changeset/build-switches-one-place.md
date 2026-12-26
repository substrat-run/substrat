---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/cli': patch
---

The control plane says which of the platform's switches are on (`SCOPE_FACETS`, `ROUTES_FACETS`, `PLATFORM_HOST`) with every request to the build service, and a build service whose own part company refuses the build of an app that declares what the differing switch decides (supervised scopes, the routes facet or the platform's host), and no other build, with the operator's instruction in the log and a sentence that tells the author it is the platform's setting. Before, it refused such an app in words that told its author to remove a declaration. The entry's refusal now says that a build service not set for it is the platform's setting. A control plane or build service from before changes nothing.
