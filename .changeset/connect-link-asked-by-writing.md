---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane': patch
---

A mailed connect link is asked for by writing (K-58 step 6, #3374 decision (b)). An operation calls `requestConnectLink(ctx, { provider, to, subject, message })` from `@substrat-run/kernel` after its own check, and the platform mints the link and mails it through its own sender, so the link's URL never reaches the app; it answers with `connect-link.sent` (the link's id and expiry) or `connect-link.send-refused`. The control plane runs it behind a switch that is off by default (`CONNECT_LINK_SEND=on`); off, each request is refused with its event. `mintConnectLinkUrl` and `connectLinkUrlOf` are the mint core the relay and the new handler (`connectLinkSendHandler`) share. vertical-host's `mintConnectLink` and `listConnectLinks` deprecation notes name the replacement.
