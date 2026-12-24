---
"@substrat-run/elements": minor
"@substrat-run/oidc-rp": minor
"@substrat-run/vertical-auth": minor
"@substrat-run/vertical-host": minor
"@substrat-run/contracts": minor
---

`<sub-auth-gate>` in elements: shows the app to someone signed in, sends anyone else straight to sign in, and draws a screen only where a redirect cannot work (just signed out, signed in without a seat, a failed sign-in, the loop guard). `SessionState` gains a `no-access` phase, and `signInHref`/`switchUserHref` take a `prompt`. A failed sign-in now returns to the page it started on with `auth_error=<code>` (`LoginError` in oidc-rp). `workerDoor` takes `unbound: true`, which a door declaration may carry.
