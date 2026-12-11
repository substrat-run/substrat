---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/demo-auth-server": minor
"@substrat-run/dashboard": patch
---

D-94: archiving a plugin built for a scope turns its sign-in client off at the tenant's auth-servers, and restoring it turns it on again. `PATCH /internal/managed-client` pauses and resumes a client the platform registered: paused, it signs nobody in, its tokens are gone and no account page lists the app. The archive happens first; when an auth-server cannot be told the route answers 502, and the same request repeated finishes it.
