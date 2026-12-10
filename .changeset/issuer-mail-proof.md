---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

Issuer mail can be proven on the broker (K-74). An issuer answers `GET /internal/delivery-mode` with the mode it holds, read without telling it anything (`IssuerDeliveryModeState`, `ISSUER_DELIVERY_MODE_PATH`), and `VerticalClient.issuerDeliveryMode` reads it (an issuer from before the read, answering 404 or 501, is unacknowledged). Retirement readiness then answers an issuer's mail `broker` only when the control plane routes it to the broker and the issuer acknowledges the live fence; otherwise `unsupported`, naming which half is missing.
