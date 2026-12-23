---
'@substrat-run/vertical-host': minor
'@substrat-run/kernel': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

The MCP endpoint speaks protocol revisions `2025-11-25` and `2026-07-28`, and asks a caller to sign in before it judges the version. The invocation line names the version, method and error code of an MCP request.
