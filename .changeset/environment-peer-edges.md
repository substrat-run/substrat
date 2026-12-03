---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/router": minor
---

A peer call from a named environment of an app now reaches the same environment of the app it calls (D-83): `staging` calls `staging`, `qa` calls `qa`, and production calls production as before. An app with no environment of that name answers nothing, and production is never called in its place. The call needs no connections of its own and causes no outside effects at the other end. A preview that no environment names still cannot make peer calls.
