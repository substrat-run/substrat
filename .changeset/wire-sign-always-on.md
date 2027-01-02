---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

Wire signing has no switch any more (K-66): `wireSignerOf` and `wireStreamSignerOf` take the key alone and always return a signer, which fails as `unset` with no key, and `platformSignedFetch` no longer reads a `sign` setting, so a control plane with no usable key refuses every call rather than sending it unsigned.
