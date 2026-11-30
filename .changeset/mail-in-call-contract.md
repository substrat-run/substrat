---
'@substrat-run/connector-mail-in': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

Mail-in is handed one connection instead of a `ScopeHost`. `acceptInboundMail` takes the platform's lookup of an address by its minted tag, `deliverInboundMail` and `sweepMailIn` one address's connection (its state, doors into its scope and a recorder of its uses), and `probeMailInConnection` its state. An address's life (`requestMailInAddress`, `rotateMailInAddress`, `revokeMailInAddress`, `mailInAddressOf`, `mailInStandingOf`, `listMailInAddresses`) takes one tenant's address book, through which the platform creates, grants and revokes the connection; the deps no longer carry an actor, and a request names no tenant. Addresses, messages, quotas and counts keep their keys and shape. `@substrat-run/control-plane-api` adds `mintedConnectionDoor`, `mintedConnectionsByAccount` and `mintedConnectionBook`, the doors for a provider whose connections the platform mints.
