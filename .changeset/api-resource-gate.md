---
"@substrat-run/contracts": minor
"@substrat-run/vertical-auth": minor
---

#4395: a vertical's API is an OAuth resource of its own, `apiResourceOf(origin)` (`https://<host>/api`). On a team auth-server a vertical admits a bearer whose `aud` is its own API resource on every route, and refuses one naming another app's, whoever it was issued to (`apiResourceOf` in `oidcAuthProvider`, passed by `oidcRpAuthProvider`). `OUTSIDE_CLIENTS_CONFIG_PREFIX` names the delivered list of outside apps a tenant lets reach its API.
