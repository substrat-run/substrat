---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/vertical-auth': patch
---

A person's erasure revokes the links they made and any sign-in link to their seat, closes an owner seat they had not claimed, and deletes the refresh tokens kept for their sign-in. Removing a member deletes those tokens too, where the sign-in is bound nowhere else.
