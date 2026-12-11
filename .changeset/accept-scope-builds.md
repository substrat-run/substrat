---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/builder': patch
---

A push by someone who may build for one scope alone is accepted and followed like any other when it asks to be. The build keeps the scope, and its release is judged within that scope's bounds when it is published. `SourceBuildService.accept` and `acceptStream` take an optional `builtForScope`.
