---
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': minor
'@substrat-run/control-plane': patch
---

A store driver can run in a loaded isolate of its own, with no network and an empty env, as a facet of its store object (D-70, part 1): `withSupervisedStoreEntry` and the supervised store entry, behind the control plane's `STORE_LOADED_ISOLATES`, off by default and reaching only a store script's first upload. Today's entry refuses an object the supervisor served. `storeDriverReleaseDigest` is also exported from `@substrat-run/contracts/store-release-digest`.
