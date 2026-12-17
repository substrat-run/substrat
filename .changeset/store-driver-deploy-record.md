---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

K-70: a store driver's first-rollout gate reads its own records — the newest finished-deploy attestation per driver and registration digest (`store_driver_attestations`, `HostAdmin.storeDriverAttestation`) and the row each rollout ended good on (`store_driver_good_rollouts`, `HostAdmin.storeDriverGoodRollout`) — caught up from each admin row in the unit that writes it, on every start and after a restore. The gate's verdict no longer depends on how much of the admin log is kept, and it reads no bounded scan of it.
