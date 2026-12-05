---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/cli': minor
---

`GET /store-drivers/:driver` reports where the first-rollout attestation gate stands for the driver's next rollout (`deployAttestation`), judged by the same function the gate uses, whether or not it is enforced; `substrat store-driver status` prints it as one line.
