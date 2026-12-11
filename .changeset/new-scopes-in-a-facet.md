---
'@substrat-run/adapter-cloudflare': minor
---

In an app that runs both scope classes, `newScopes: 'supervised'` on the scope host starts every scope the deployment does not hold yet in a facet, at its first provision or load. A scope that already has rows stays where it is until it is moved, and a release that runs the object form alone refuses a scope started this way instead of serving it empty. Absent, nothing changes.
