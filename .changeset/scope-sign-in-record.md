---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/router': patch
'@substrat-run/vertical-egress': patch
'@substrat-run/control-plane': patch
---

The directory records the sign-in each app instance was delivered, and the router verifies a person's token on a store call against it (K-67, #3567). Each delivery of `substrat:auth` (the configure route, a managed tenant's provision, a preview's login) records its issuer and the app's own client, never the secret, on the scope's row (`HostAdmin.recordScopeSignIn`, optional and audited, implemented by the Cloudflare host; a reap clears it). The record rides the resolved route (`RouteTarget.signIn`, and `sign_in` on a KV route entry, present only when one is recorded) to the router, which hands it to egress with the dispatch, and egress passes it back as the store call's caller. It replaces the router's own per-app setting, which is removed. Off by default: the control plane records only with `SCOPE_SIGN_IN_RECORD` set to `on` (off, a delivery of `substrat:auth` clears any record instead), nothing is backfilled, and until an instance's next delivery a store call naming a person is refused, as before. With it on, one delivery at a time holds the scope until its record (`HostAdmin.beginScopeSignIn` and `abandonScopeSignIn`, optional, over a new directory table `scope_sign_in_holds`, at most a minute): another delivery is refused with a 409 problem document meanwhile, a delivery that changes the record clears it as it begins, a held delivery is aborted after 45 s (`configureInstance` takes an optional `deadlineMs`), and for ten minutes after a hold left unreleased every delivery records null, so the directory never records an older sign-in over a newer one. New in contracts: `scopeSignIn` and the `recordScopeSignIn` admin action. The pure SQLite directory carries the two new columns and records nothing.
