---
"@substrat-run/builder": patch
---

The studio can sign a person in, for one scope, at the issuer that scope signs in at (`/api/auth/tenant/:tenantId/scope/:scopeId/login`, D-94), behind `STUDIO_TENANT_SIGN_IN=on`, off by default. The sign-in is a person cookie of its own, never a platform session, and admits nobody yet.
