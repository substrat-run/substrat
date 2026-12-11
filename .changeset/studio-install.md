---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane-client": minor
"@substrat-run/dashboard": patch
---

D-94: a person an app lets build for a scope confirms the install of a plugin built for it (`studioInstallFor`, `ControlPlaneClient.studioInstall`). The app is asked again on every call. The confirmation names the digests of the version's install review and of the promote review over the version it replaces, and the entitlement keys the plugin needs that the tenant does not hold, and anything else answers the review again. It adds the plugin's own name and none of those: an install that needs one the tenant lacks is refused until the workspace's owner adds it. The own name counts as one of them when an engine, or another app the tenant can install or runs, goes by it (`ownNameEntitlement`). A plugin the tenant suspended or archived is refused until the tenant turns it on or installs it again. Each step is a request to the control plane's own route as the tenant holding the scope, and each install is written to that tenant's admin log first (`confirmStudioInstall`).
