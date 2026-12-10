---
"@substrat-run/control-plane-client": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

The studio can ask for its sign-in at the issuer a scope signs in at (D-94), naming the tenant and the scope: `POST /internal/builder/studio-sign-in` (`ControlPlaneClient.studioSignIn`, `studioSignInFor` in control-plane-api), off until `STUDIO_TENANT_SIGN_IN` names the studio's hostname. A managed tenant's scope reap also removes the studio's client at its manager's auth-servers.
