---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/builder": patch
---

A source build of a pinned revision can run without a client holding the request (#2951). The builder accepts it, answers its id at once, and runs it from its agent's alarm through to an outcome on the build record it already keeps; a reset of the agent starts it again (three starts at most), and a build that waited out its vertical's queue is queued again rather than failed. `SourceBuildService.accept` is the control plane's side, and staff accept one with `POST /verticals/:slug/builds`. An accepted build's release is not yet kept or published, and `substrat push` is unchanged.
