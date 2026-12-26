---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/cli': patch
---

The control plane says which of the platform's switches are on (`SCOPE_FACETS`, `ROUTES_FACETS`, `PLATFORM_HOST`) with every request to the build service, and the build service refuses a build before it starts when its own part company, naming the platform's setting. Before, a build service not set like the control plane built until the entry was refused, in words that told the app's author to remove a declaration. The entry's refusal now says that a build service not set for it is the platform's setting. A control plane or build service from before changes nothing.
