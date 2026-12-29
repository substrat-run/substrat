---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
---

A moved scope's request is sent once more to where it is served. `SCOPE_MOVED_HEADER` is the response header a copy of a scope sets when it is no longer the one served and nothing of the request ran; the router asks the directory for the route again and, where another script now serves the scope, sends the request there once. `createFreshRouteResolver`, `freshRouteRead`, `freshPeerCallRead` and the peer resolver's `fresh` argument read a route or a peer call from the directory with the router's memory of it dropped, and `RouteMemoryCache.delete` forgets one entry.
