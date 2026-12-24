---
"@substrat-run/vertical-host": minor
"@substrat-run/model-emit": minor
"@substrat-run/cli": minor
---

An app on the generated entry can be the target of an MCP chain (#4532): when its modules delegate to another app on the `mcp` channel, `workerDoor`'s new `mcpDelegations` option takes that app's call to `/api/mcp` for a person, only on the MCP endpoint, only as a person the app already knows, and capped to the declared keys. An entry that declares no such delegation is unchanged.
