---
'@substrat-run/contracts': minor
'@substrat-run/cli': minor
'@substrat-run/model-emit': minor
'@substrat-run/model-view': minor
'@substrat-run/dashboard': patch
'@substrat-run/vertical-host': patch
'@substrat-run/dev-issuer': patch
---

A manifest's `delegations` may give an acting app the person's own keys, `permissions: 'own'` (#3360), in place of a key list. It names `mcp`. Every module naming one actor declares the same form, and `own` beside a list is refused. The registry carries it to `substrat push`, the push boundary and the dashboard's delivery, which hands it to the team auth-server as the grant form #3360 added. `PERMISSIONS.md` renders it, the promote diff itemises a move onto it as a widening (`ownKeys`, `listed`), and the bump classifier ranks that move minor and flagged, and a move off it major. The peer door (vertical-host's worker door, the dev issuer's people) takes a declaration of either form and caps nothing by `own`, which never reaches it.
