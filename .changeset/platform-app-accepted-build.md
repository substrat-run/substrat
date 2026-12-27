---
'@substrat-run/control-plane-api': minor
---

A staff push of an app no tenant owns, which asks for an accepted build (`Prefer: respond-async`), is accepted under the platform's own name instead of being built while its client waits. It is followed at the progress route with `?tenantId=platform`, and its release is handed over by the build service alone, unmetered, as the waited-for build of such an app was.
