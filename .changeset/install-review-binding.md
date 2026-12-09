---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

An install may carry the install review its admin acknowledged (`installReview`): the control plane refuses it as `install_review_stale` when the review no longer holds, and the provision's admin-log row records it.
