---
'@substrat-run/vertical-host': minor
'@substrat-run/vertical-auth': minor
---

`/api/mcp/code` can hold `search` to a per-client policy (`mcp.code.clientPolicy`), intersected with the delegated scope and the person's keys; a bearer subject names its MCP client as `client` (#3705).
