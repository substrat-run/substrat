---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

A subject erasure can name the person's sign-ins (K-67): the control plane computes their store actor under every actor key it holds (`storeActorKeysFrom`, `storePersonActors`) and hands those to each store's `substrat.erase` as `actors`, beside the subject. With no key held, such an erasure is refused before anything is erased.
