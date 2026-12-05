---
'@substrat-run/control-plane-api': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

A store driver's rollout and rollback audit rows record the registration digest they were moved under (`registrationDigest` on `beginStoreDriverRollout` and `finishStoreDriverRollout`). With the first-rollout attestation gate on, a rollout is judged again after a deploy changes the driver's isolation basis, and needs an attestation written after the last good rollout.
