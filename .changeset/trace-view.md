---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/dashboard": patch
---

A request can be followed through its trace (#3628): `GET /observability/trace` answers every hop one W3C trace id has in a tenant, in order, with each hop's app, scope, outcome and duration and no payload: the router's request, each app's operation, a call from one app into another, the calls each made, the events it emitted (from the lake) and the delivery broker's handoff and deliveries. Each source says whether it was read, and a hop not received yet is listed with how many arrived. In the dashboard, a request in Logs offers "Follow its trace".
