---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

An outside connector's release can be uploaded, approved by a person and revoked on its exact bytes (#2614, outside-connectors.md §2). Contracts carry the release manifest and upload shape (`outsideConnectorManifest`, `outsideConnectorReleaseUpload`) and three admin actions; hosts write each step as one admin-log row (`HostAdmin.recordOutsideConnectorRelease`). The control plane names a release by the digest it takes of the bytes it received (`bundleDigestOf`, as a listed version is admitted, #3612), keeps the bytes content-addressed and hashes them again on every read, and reads a release's live approval back from the admin log on every ask, refusing when the log cannot be read. The routes answer 501 unless the control plane is given a store for the bytes (`outsideConnectorReleases`). Nothing runs a release yet.
