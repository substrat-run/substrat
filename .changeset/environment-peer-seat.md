---
'@substrat-run/kernel': minor
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': minor
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

D-83: a named environment's scope is seated as an environment's when its name is defined, on every serve and by `substrat scope provision` (no longer refused 409 for having no owner of record), so a clean-room environment's declared peers hold grants and a call from the same-named environment of a peer app is answered. Its peers are seated no further than the app's install holds them: `peerSeats` takes a cap (`peerSeatCapOf`), a peer status row carries the keys it holds (`held`), and `/internal/reconcile` takes `peerCap` and answers `peerCapped`.
