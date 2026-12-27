---
'@substrat-run/control-plane-api': patch
---

A retirement's copy is read back from the store and compared with what was written before anything relies on it: every entry against the digest stored with it, and the manifest against the one filed. A copy that does not read back is refused (409, reason `copy_unverified`), nothing of it is kept and nothing is wiped.
