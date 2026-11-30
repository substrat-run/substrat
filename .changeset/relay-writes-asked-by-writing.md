---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane': patch
---

A vertical asks for a connection bind or unbind, a connect link's revoke, and a mail-in address request, rotation or revoke by writing (#3374, K-58 step 6, decision (d)(1)): `requestConnectionBind`, `requestConnectionUnbind`, `requestConnectLinkRevoke` and `requestMailInAddressChange` in `@substrat-run/kernel` write a platform intent, the control plane's drain runs the relay's own core for the scope and the person the kernel stamped (`relayWriteIntentHandlers`), and the outcome comes back as a kernel-authored event (`connection.binding-applied`/`-refused`, `connect-link.revoked`/`.revoke-refused`, `mail-in.address-applied`/`-refused`). The mail-in address never enters the journal. The relay routes stay accepted until step 7; vertical-host's deprecation notes name the replacements.
