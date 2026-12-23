---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
---

A suspended app may clear its peer binding, and still never make, move or change one (`peerBindingCallerMay`), so a team delete can release two suspended apps bound to each other. Binding an app's contracts again without a choice keeps the install it already holds instead of asking for one.
