---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

The platform's routes module answers a routes facet that does not answer at all, because its code throws as it is loaded or outside its handlers, with a `500` problem document that carries none of the app's error text, and logs the error. Before, the throw left the script and the runtime answered with its own exception page. It is supplied only behind `ROUTES_FACETS`, which is set in no environment.
