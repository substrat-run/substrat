---
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': minor
'@substrat-run/dev-issuer': minor
---

The MCP surface says more about how its tools are used. `mountOperations`' `mcp.instructions` (and `mcp.code.instructions`) answers the handshake with the server's instructions, text or a per-request function, omitted when absent. An operation's `mcp: { destructive, idempotent }` hints what a write does that its method cannot say, so a `POST` that archives is marked destructive and the client decides whether to confirm it; `defineOperations` refuses one on a `GET` and `destructive: false` on a `DELETE`. A derived operation route now reads a field declared as an array from a repeated query parameter, as `mountRoutes` does (`?keys=a&keys=b` is `['a', 'b']`). The dev issuer registers clients dynamically (RFC 7591), serves RFC 8414 metadata and mints an access token for the `resource` a client names (RFC 8707), so an MCP client signs in to a vertical's local `/api/mcp` with the picker.
