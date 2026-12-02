---
"@substrat-run/contracts": minor
"@substrat-run/cli": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/builder": patch
---

`substrat push --async-build` (or `SUBSTRAT_ASYNC_BUILD=1`) has the platform accept the build and answer at once, then follows it to its version and prints what a waited-for push prints (#2951). `POST /verticals/:slug/deploy` accepts the build when its client sends `Prefer: respond-async`, after the same pin and ownership checks, and answers 202 with where to follow it: `GET /verticals/:slug/deploy/:buildId`, readable by the workspace that pushed it. A control plane that cannot accept ignores the preference and builds while the client waits. The builder keeps the release's data-loss check and warnings on an accepted build's record. Without the flag, `substrat push` is unchanged.
