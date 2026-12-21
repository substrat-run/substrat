---
'@substrat-run/builder': patch
---

The studio's **Build release**, Run and production-data preview ask for an accepted build and follow it in production too: `STUDIO_ASYNC_BUILD` is set on in the builder's production config, as it has been on TEST since 11 December. Removing the variable returns to a build the page waits for.
