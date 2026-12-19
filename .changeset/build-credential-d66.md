---
"@substrat-run/control-plane-api": minor
"@substrat-run/dashboard": patch
"@substrat-run/control-plane": patch
---

A push to a connected GitHub repository starts its build with a credential for that one commit (D-66). The control plane mints it at `POST /build-tokens` for the platform's own services only; it names the team, the app and the commit, lasts ten minutes, and reaches nothing but `POST /verticals/:slug/builds`. Building on push stays switched off.
