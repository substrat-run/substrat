---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/dashboard": patch
"@substrat-run/control-plane": patch
"@substrat-run/builder": patch
---

A push to a connected GitHub repository starts its build with a credential for that one commit (D-66). The control plane mints it at `POST /build-tokens` for the platform's own services only; it names the team, the app, the commit, the version and the build's id, lasts ten minutes, and reaches nothing but `POST /verticals/:slug/builds`. Used again it answers with the same build, and so does a redelivery after a lost answer: the caller names the build, and the builder accepts an id once. Building on push stays switched off.
