---
'@substrat-run/contracts': minor
'@substrat-run/router': patch
'@substrat-run/vertical-egress': patch
---

The platform's internal MCP line (#3360): a master app's forwarded MCP call is delivered to another app of its own tenant as an ordinary request to that app's `/api/mcp`, on the router's public path, so the target's request wrapper, bearer verifier and per-tool ceiling all run. The app POSTs to `MCP_LINE_URL` with the person's token and the target's resource in `substrat-mcp-resource`; egress hands it to the router over the existing peer binding with the dispatch's caller, and the router delivers only when the resource's hostname is an app in the caller's tenant and the token names exactly that resource. A delivery goes on the version 2 wire envelope alone, never the shared router credential, and is refused when the router cannot sign it so. Off by default: the router refuses every call on the line unless `MCP_LINE` is `on` and it signs version 2 (`WIRE_SIGN_VERSION=2`). New in contracts: `MCP_LINE_HOST`, `MCP_LINE_URL`, `isMcpLineHost`, `MCP_LINE_RESOURCE_HEADER`, `MCP_LINE_FORWARDED_HEADERS` and `mcpLineCaller`.
