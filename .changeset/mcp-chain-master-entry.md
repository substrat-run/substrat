---
"@substrat-run/vertical-host": minor
"@substrat-run/model-emit": minor
"@substrat-run/cli": minor
"@substrat-run/vertical-auth": minor
---

An app on the generated entry can be the master of an MCP chain (#4532): `substrat.entry.mcpApps` names a module exporting `mcpAppRoutes(c)`, and the entry hands `/api/mcp` the person's other apps through `workerDoor`'s new `door.mcpApps(routes)`, which exchanges the person's own bearer at this MCP endpoint, from whichever MCP client holds it (vertical-auth's new `presentedMcpBearer`), at the install's issuer for a token for each app. An entry that declares no `mcpApps` is unchanged.
