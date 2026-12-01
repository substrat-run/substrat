---
"@substrat-run/adapter-cloudflare": minor
---

K-68 (directory split), step 3e, the second family: a tenant flipped to its own directory object now also reads its memberships, tenant-level grants and removal fences there and writes them there first, with the one directory written after it as the fallback. A flip records which tables it moved, so a release that moves another family never widens a tenant already flipped. Off unless `DIRECTORY_CUTOVER` is `on`.
