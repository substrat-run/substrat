---
'@substrat-run/control-plane-api': patch
---

A container's public-read view counts a bucket's bytes once, not once per point the provider answers it in, and counts budget refusals, which carry no bytes, instead of reading them as 0 (the count and the bytes are now asked in two queries).
