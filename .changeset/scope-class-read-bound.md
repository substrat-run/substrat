---
'@substrat-run/adapter-cloudflare': patch
---

In an app that runs both scope classes, a call to a scope no longer costs an extra request to ask which class serves it: the object asked checks and runs the call in one request, and a scope served from a facet asks the old object once per isolate instead of on every call.
