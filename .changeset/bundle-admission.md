---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

A version records `bundleDigest` (never accepted from a publish request: hosts store `storedVersionInput`), the sha256 the control plane takes of the module bytes it receives at a push, before it uploads them. A staff admission records the digest it vouched for, and every upload from a version's archive script re-hashes the bytes it reads back and logs what it found. With `bundleAdmission: 'enforce'` (off by default) an upload of other bytes is refused, and so is a listed app's version pushed before the digest, at admission, promote and listing (#3612).
