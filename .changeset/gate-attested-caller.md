---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': patch
'@substrat-run/platform-host': patch
'@substrat-run/model-emit': patch
'@substrat-run/router': patch
'@substrat-run/vertical-egress': patch
---

D-91: the platform's exits name the scope that calls (`x-substrat-egress-caller`, replacing whatever the app wrote), the uploader marks the egress gate binding `isolated` only for a release whose main module is a trusted platform host build, and the fence re-reads that build's state and asks the directory (`gatedCaller`) for the caller's app and kind before it passes a call or injects a credential: a revoked build is refused, an unknown one is inert. All behind `PLATFORM_HOST` and `GATED_FENCE`, off by default.
