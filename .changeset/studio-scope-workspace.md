---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane-client": minor
"@substrat-run/builder": minor
---

D-94: a person an app lets build for one scope gets a studio workspace of that scope's own. `SourceBuildService`'s `build`, `buildStream` and `record` take an optional `builtForScope`, sent to the builder as `BUILT_FOR_SCOPE_HEADER`, and a push with a scope-builder credential names its scope there. The answer to `studioBuilder` carries `place`: the tenant, the app serving the scope, and the contracts it offers.
