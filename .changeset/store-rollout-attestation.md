---
'@substrat-run/control-plane-api': minor
'@substrat-run/kernel': minor
---

A store driver's first rollout can wait on a person's attestation that the deploy registering it has finished (`storeReleases.deployAttestation: 'enforce'`, off by default). The attestation is `store-driver rebuild --deploy-finished`, whose audit row now records the digest of the registration it was made under (`storeDriverRegistrationDigest`, `findStoreDriverDeployAttestation`).
