---
'@substrat-run/model-view': minor
'@substrat-run/cli': minor
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A listed app takes no breaking promote within its major (K-65, #3539). A promote of a listed app is ranked by the rules `substrat changeset` writes with, and one ranked major, or one that cannot be ranked, is refused unless its semver major is greater than the version it replaces. No acknowledgement passes it, and a private app's promote is not judged.
`@substrat-run/model-view/bump` is the classifier, moved from the CLI so a host can import it; `@substrat-run/cli` re-exports it unchanged.
`substrat push` carries the vertical's `model.json`, `openapi.json` and `PERMISSIONS.md` verbatim in the manifest's new optional `artifacts`, and leaves them out with a warning when the stored manifest would pass the size bound. The control plane keeps them for a listed vertical only.
Kernel: `releaseWithinMajorRefusal`, `breakingWithinMajorRefusal`, `majorOf` and `releaseArtifactsOf`. Both hosts refuse in the unit that moves the channel, where the listing is read. Contract tests: `listedReleaseContractSuite`.
