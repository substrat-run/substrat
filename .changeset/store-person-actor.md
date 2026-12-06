---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/adapter-sqlite": patch
"@substrat-run/vertical-host": minor
"@substrat-run/contract-tests": patch
"@substrat-run/router": patch
---

A scope-store call can be made for the signed-in person (K-67). Host code passes the person's access token as `onBehalf` (`getScopeStore`'s options, or `door.storeCall`); the router verifies it against the issuer the platform records for the app, signs a pseudonymous person on the store envelope's version 2 and strips the token, or refuses with `substrat.person_refused`. No issuer is recorded for any app by default, so a call with a token is refused and every other call is made as the app, as before. A host with no router in front of its store refuses a token, and a direct binding hands the driver the actor `app`. `@substrat-run/contracts/store-actor` adds `storePersonActor` and `storeSessionActorVerdict`, the rule a driver ties a session to its actor by.
