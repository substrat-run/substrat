---
"@substrat-run/adapter-cloudflare": minor
---

K-68 (directory split), step 3e, the third family: a tenant flipped to its own directory object now also creates its organizations there first and reads them there, and a membership or grant naming an org is judged against the object's own organizations. A tenant flipped before this release keeps its organizations in the directory until it is flipped off and on again. Off unless `DIRECTORY_CUTOVER` is `on`.
