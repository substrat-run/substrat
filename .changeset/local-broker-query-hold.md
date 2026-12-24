---
'@substrat-run/adapter-sqlite': minor
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': patch
---

D-90: the pure host's local broker (`createLocalVerticalBroker`) can hold a synchronous call one app makes to another as itself to the target's declared queries, as the router's `PEER_CALLS_QUERY_ONLY` and `substrat serve --peer-query-only` do. It is off by default (`holdToQueries`); a call made for a person is never held, and neither is a queued call, which only the platform places (`broker.placeQueued`): an app's own client has no way to say a call is queued, and a `queued` it passes is dropped. Whatever the switch says, `onAppCall` is told of each call made as the app and whether the target declares it a query, so a harness sees which calls the hold would refuse before turning it on. `SqliteScopeHost.servesQuery` says which operations are queries, and every transport refuses with one text, `peerCommandRefusedMessage` (contracts).
