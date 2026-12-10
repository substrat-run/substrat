---
"@substrat-run/builder": patch
---

The studio can sign a person in at the issuer a tenant's people sign in at (`/api/auth/tenant/:tenantId/login`, D-94), behind `STUDIO_TENANT_SIGN_IN=on`, off by default. The sign-in is a person cookie of its own, never a platform session, and admits nobody yet.
