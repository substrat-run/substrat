---
'@substrat-run/vertical-host': minor
---

An opt-in MCP code-mode endpoint, `/api/mcp/code` (#3705): `mountOperations(…, { mcp: { code: {} } })` mounts it beside `/api/mcp`, which is unchanged. It lists one read-only tool, `search`, which finds the app's reads the caller could call. Each match carries the tool id `/api/mcp` takes, a summary and compact TypeScript signatures, and an answer holds at most 25 matches. It is its own protected resource, and it is off unless asked for.
