---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane-client': patch
'@substrat-run/control-plane': patch
---

A store driver's first rollout, and one after a deploy changed its registration, now waits for a person's attestation (`store-driver rebuild --deploy-finished`) on every control plane: the `deployAttestation` option and the hosted `STORE_ROLLOUT_ATTESTATION` setting are gone, and the status read always reports the gate `enforced`. A rollback is still never held.
