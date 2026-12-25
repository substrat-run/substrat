---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
---

The platform signs uploads to a connection's storage (#4315): a SigV4 signer in contracts, held to AWS's test vectors; the five storage calls an upload makes, made by the platform to the connection's typed host through `sendToTypedHost`, the one path the header check takes too; and `presign.signing`, which names the key's fields (`injectAs: { as: 'sigv4' }`) in place of upload code. A connector's `upload` hooks are refused. Behind `SOURCE_ITEM_UPLOAD`, set in no environment.
