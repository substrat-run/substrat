---
"@substrat-run/adapter-cloudflare": minor
---

K-68 (directory split), step 3e, the fourth family: a tenant flipped to its own directory object now also grants and revokes its entitlements there first and reads them there, the scopes' projection and one tenant's meters included. A tenant flipped before this release keeps its entitlements in the directory until it is flipped off and on again. Off unless `DIRECTORY_CUTOVER` is `on`.
