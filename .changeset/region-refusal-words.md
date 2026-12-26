---
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': patch
'@substrat-run/adapter-cloudflare': patch
---

In a region that lacks AI or file storage, the model host and the attachment store answer with one 503 problem, `This region does not offer …`, reason `region_does_not_offer_<ai|files>`, in place of a bare fetch error. `contracts` adds the fixed vocabulary `REGION_CAPABILITIES`, and `regionRefusal` and `regionGuard`; names in the region's list are matched whole.
