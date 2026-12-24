---
'@substrat-run/kernel': minor
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': minor
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

D-83: a named environment's scope is seated as an environment's when its name is defined, on every serve and by `substrat scope provision` (no longer refused 409 for having no owner of record), so a clean-room environment's declared peers hold grants and a call from the same-named environment of a peer app is answered. Its peers are seated no further than the app's install holds them: `peerSeats` takes a cap (`peerSeatCapOf`), a peer status row carries the keys it holds (`held`), and the seat is a route of its own, `/internal/environment-seat`, which a host answers only when it can apply the cap (`appliesPeerCap`), so a deployment whose packages predate it is refused with nothing seated. The cap is stored in the scope and bounds what its peers hold, so the next seat takes back a key the install lost and gives back one it regained (`capPeerDeclarations`). A move into a facet and back carries the source's cap with the scope.
