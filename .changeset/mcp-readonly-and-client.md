---
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': minor
---

MCP: a POST operation that only reads declares `mcp: { readOnly: true }` and is hinted read-only (#4710); `mcpClientOf(c)` gives `resolveStub` the client's name, version and protocol revision and a session id, which `initialize` now hands out as `Mcp-Session-Id` (#4736).
