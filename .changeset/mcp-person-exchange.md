---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/vertical-host': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-auth': minor
'@substrat-run/dev-issuer': minor
'@substrat-run/demo-auth-server': patch
---

Calls as the person between a team's apps, over MCP (#3360, one-model §5.6). A delegation grant may name the person's own keys (`permissions: 'own'`, `OWN_KEYS`) instead of a key list: the call may do whatever the person holds in the host, and a tool with no single leading key stays refused to it on the MCP endpoint, as to every delegation. The form reaches the MCP channel only; a peer call carries a key list. New, behind the issuer's `MCP_PERSON_EXCHANGE` setting (off by default) and the dev issuer's `personExchange` option: an app trades a person's bearer at its own MCP endpoint for a five-minute token to another app's MCP endpoint, where that app delegates to it on both the `mcp` and the `peer` channel. The token carries the MCP client the person was using, so the host holds the call to that client's policy (`AuthSubject.client`) and its history names it (`delegationStamp.client`). Kernel: `ScopeDelegation` gains `ownKeys` and `client`.
