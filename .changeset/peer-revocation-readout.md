---
"@substrat-run/adapter-cloudflare": minor
---

`peerReadEvidence` reads out each revocation in a `PEER_READ_MODEL=compare` window: how long the key was still seen wrong and when a cold read first agreed, both timed from the first comparison that saw the refusal, against K-72's 240 s estimate (`PEER_REVOCATION_ESTIMATE_MS`) and D-77's 300 s bound.
