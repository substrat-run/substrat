---
"@substrat-run/adapter-cloudflare": minor
---

K-68 (directory split), step 3e, the sixth family: a tenant flipped to its own directory object now also mints, revokes, spends and restores its connect links there first, and reads and lists them there. The rest of a connection (its record, credential, sealing keys, connector state and grants) is still the directory's. A tenant flipped before this release keeps its connect links in the directory until it is flipped off and on again. Off unless `DIRECTORY_CUTOVER` is `on`.
