---
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': minor
---

MCP: a tool can answer with image content. Declare the output field with `mcpImage` and name it in `mcp: { images: [...] }`; `mountOperations` sends it as an MCP image block ahead of the text block. PNG, JPEG, GIF and WebP, at most 1 MiB per image and 4 MiB per request, refused rather than cut. Other tools answer as before.
