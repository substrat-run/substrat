---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
---

A supervised scope's supervisor can check a peer call's router-signed envelope itself before its facet runs it (`admitSignedPeer`), behind `SUBSTRAT_SUPERVISOR_SIGNED_PEER`, off by default: the peer door hands the envelope on beside the call (`verticalInvokeLocal`'s `signedPeer`), and the facet runs the signed operation and input.
