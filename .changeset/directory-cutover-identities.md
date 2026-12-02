---
"@substrat-run/adapter-cloudflare": minor
---

K-68 (directory split), step 3e, the fifth family: a tenant flipped to its own directory object now also links and unlinks its identity links there first and resolves and reads them there, the scopes' identity projection included. The cross-tenant login reads still read the directory's copy. A tenant flipped before this release keeps its identity links in the directory until it is flipped off and on again. Off unless `DIRECTORY_CUTOVER` is `on`.
