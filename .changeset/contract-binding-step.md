---
'@substrat-run/control-plane-api': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/dashboard': minor
---

An install binds its app's contract uses as its last step, with the person's choice of host or install where several fit, and an install whose binding would be refused is refused before anything is made. The binding route answers an install that uses no contract without reading the team's other installs, and exports its answer type and the binding decision. Where the app also takes its people from the app its contracts bind to, the two choices are one (`oneInstallChoice`): either answers the other, and two installs of that app are refused before anything is made.

A peer binding is one row per app, whichever of a workspace app's two names it carries. Every write names it by the new kernel rule `peerBindingName` (the name the caller's running version declares in `calls`, else the registered one); `resolvePeerInstance`, the router's peer read and `peerBinding` find it under either name (`peerBindingFor`), so an install bound under the registered name is the one a call by the bare name reaches; and `setPeerBinding` takes a row the caller holds for the app under its other name along (`peerBindingWrite`). `peerBinding` answers the row's own name. A name that already means another app, by a row or by a live app registered as exactly it, is never taken for this one, unless a person picks by that name. `setPeerBinding` refuses a child scope as a target, as every call does, and no contract binding offers one.
