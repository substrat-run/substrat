---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

A seeded preview's scope keeps the world build it began until it completes (`world_build` in `_substrat_meta`), so a seating whose answer was lost, or a push racing another's build, is refused (`WORLD_BUILD_RUNNING`, `WORLD_BUILD_FAILED`) rather than read as built. A completed build's close is tried again by the same instant, a named environment is never discarded for an open build, and a push with `keepWorld` closes one without building, keeping every record.
