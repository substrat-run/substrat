---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane': patch
'@substrat-run/vertical-egress': patch
---

The platform signs uploads to a connection's storage (#4315): a SigV4 signer in contracts, held to AWS's test vectors; the five storage calls an upload makes, made by the platform through the egress worker's `PlatformConnectionCalls` to the connection's typed host; and `upload.signing`, which names the key's fields (`injectAs: { as: 'sigv4' }`) in place of upload code. A connector's `upload` hooks are refused. Behind `SOURCE_ITEM_UPLOAD`, set in no environment.
