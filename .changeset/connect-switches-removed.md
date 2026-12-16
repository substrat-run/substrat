---
'@substrat-run/control-plane-api': minor
---

Breaking: a connect link asked for by writing and the credential form are always on. `ConnectLinkSendDeps`, `ConnectCredentialDeps` and `connectCredentialDrainHandler` no longer take `enabled`, and `CONNECT_LINK_SEND_OFF` and `CONNECT_CREDENTIAL_OFF` are removed.
