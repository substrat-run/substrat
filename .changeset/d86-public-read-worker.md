---
"@substrat-run/contracts": minor
"@substrat-run/cli": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/router": patch
"@substrat-run/vertical-egress": patch
---

D-86: an app's worker may declare a public read (`substrat.publicRead`: `true` or `{ maxBytes }`). The push carries it on the manifest, the route read lifts it beside the outbound hosts (`RouteTarget.publicRead`), and the router hands it to the egress worker, which admits a `GET` or `HEAD` to an undeclared public host as a public read only behind `PUBLIC_READ=on`, off in every environment.
