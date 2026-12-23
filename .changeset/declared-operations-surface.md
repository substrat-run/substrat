---
'@substrat-run/vertical-host': minor
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
---

vertical-host: `operationSurfaceOf` states the declared operations, their MCP tools and the API document as JSON, and `mountOperations` and `mountMcp` mount from it wherever they take the operations (25d A).
model-emit: an entry whose scopes and routes all run as facets holds the operations and the API document as that data, importing neither the model nor the document module.
cli: `substrat entry` has the app's own vertical-host make that data for such an entry.
