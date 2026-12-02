---
"@substrat-run/contracts": patch
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/builder": patch
---

An accepted source build can now be of submitted source, not only a pinned revision (#2951). `POST /verticals/:slug/builds` (staff) takes a snapshot, and the builder keeps it in its agent's storage before it answers, so every start of the build, a restart after a reset included, stages the same tree, and the release is published as an accepted revision's is. The snapshot is dropped once the build has built, failed or been given up. `POST /verticals/:slug/deploy` and `substrat push` are unchanged.
