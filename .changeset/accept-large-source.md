---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/builder': patch
---

A push that asks for an accepted build is accepted whatever the size of its source: the control plane streams the snapshot to the builder, which keeps it as it arrives. Before, a source over 8 MiB encoded was built while the push waited. `SourceBuildService` gains the optional `acceptStream`.
