---
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': minor
'@substrat-run/vertical-auth': minor
'@substrat-run/platform-host': minor
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
---

Each install can limit how many new people its open sign-up admits a minute (#2773). `substrat.entry.signUp.rateSetting` names a `kind: 'count'` setting the provision module's `envSpec` declares; no value is no limit, `0` and any value that is not a whole number admit nobody, and the dashboard refuses a malformed one when it is saved. The count lives in the identity object's memory, and a newcomer past it is answered as when sign-up is closed. An app that sets `rateSetting` needs this release of `@substrat-run/vertical-auth` too: an identity object from an older one cannot count, so on an install with a limit a newcomer's sign-in fails.
