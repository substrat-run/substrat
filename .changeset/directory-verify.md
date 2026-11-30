---
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane": patch
---

K-68 (directory split), step 3d: the directory can compare itself with the split's objects, owner by owner — every row by the same statement and digest on both sides, with a key still in flight reported apart from a difference — and, for a tenant whose rows agree, build its routes from its object and compare them with the ones the directory publishes, without publishing them. The report is per tenant, says when it last ran, and is readable by staff at `GET /api/directory-split/verify`. Off unless both `DIRECTORY_MIRROR` and `DIRECTORY_VERIFY` are set.
