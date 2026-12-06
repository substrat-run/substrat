---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A version's capability record can hold the SHA-256 digests of per-deployment values for its legacy checks (`perDeployment`, Q10, #3374 decision (c)), minted with `mintDeploymentCredential` and digested with `deploymentCredentialDigest` from `@substrat-run/contracts/wire-auth`. The control plane accepts such a value on its up-call routes only for a scope the holding script serves. The fleet walk carries the digests and refuses to withdraw the lists of a script that holds them, and the readiness report stops naming that script's up-calls. A capability-record read takes `deploymentRef`, and `perDeployment: true` for only the records holding values. A person delivers the values with the staff re-wrap, `POST /verticals/:slug/rewrap`: a dry run by default, and applying it needs `versionRewrap: 'on'`. It serves a never-rebuilt version again in place with values minted for its serving script (`VerticalBundle.ownLegacyValues`, which the WfP uploader puts under its `legacyCredentialNames`). The readiness report's standing per-deployment blocker is gone, since each script is now named by its own up-calls.
