---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/model-emit': minor
---

The first half of uploads straight to the customer's own storage (#4315), with nothing that calls them yet. An app declares `sourceWrites` and opens an upload session in an operation with `ctx.sourceItems.mintUpload`, then proves each later step with `ctx.sourceItems.continueUpload`; both hosts record it in two new spine tables, `_substrat_source_uploads` (one audit row per upload, kept 90 days, never a name or a key) and `_substrat_source_upload_proofs`. Contracts add the provider's upload limits and the `upload` connector declaration, the 16 MiB single-`PUT`-or-parts plan, the key the platform builds and the `rename` rule's name, the single-`PUT` and part link checks, the upload refusal reasons, and a connected folder's mode (`read` unless the tenant chooses `read-write`). `PERMISSIONS.md` shows an app's source uploads.
