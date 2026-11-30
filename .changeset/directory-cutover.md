---
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane": patch
---

K-68 (directory split), step 3e: a tenant whose last comparison verified, with the dual-write on, can be flipped so that it reads its role definitions from its own directory object and writes them there first, with the one directory written after it as the fallback. While a tenant is flipped, the directory refuses any other write of its role definitions, and the dual-write leaves those rows alone in the object. Flipping it back drains every write the object made first into the directory before reads return there. The flag is kept by the directory and recorded in the registry; staff read it at `GET /api/directory-split/cutover` and flip it at `POST /api/directory-split/cutover/:tenantId`. Off unless `DIRECTORY_CUTOVER` is `on`.
