---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': patch
'@substrat-run/router': patch
---

K-66 amended (#4149): a router route delivered on the internal MCP line to `/api/mcp` may name its caller — the master app, its scope and the person (`person:` and the bearer's digest) — and the platform entry records it for the receiver (`wireVerifiedCallerOf`). Anywhere else a route naming a caller is still refused as `caller`. New in contracts: `wireCallerShapesOf`, the rows the signer and the verifier hold an envelope to. The router signs the row only when `MCP_LINE_CALLER` is `on`, off by default, because an entry built before this refuses it.
