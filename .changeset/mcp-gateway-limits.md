---
'@substrat-run/vertical-host': minor
'@substrat-run/vertical-auth': minor
---

The MCP gateway reuses one token per app within a request and bounds how many calls to other apps one request may make (`MCP_APPS_LINE_CALLS_MAX`); `personTokenCache()` reuses a person's exchanged token for at most a minute (`PERSON_TOKEN_REUSE_SECONDS`).
