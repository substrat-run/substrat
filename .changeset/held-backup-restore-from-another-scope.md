---
'@substrat-run/control-plane-api': minor
'@substrat-run/kernel': patch
---

A held backup restores into another scope of the same tenant with `{ "sourceScopeId" }`, so a reaped or fenced scope's backup of any size has a way back (D-69, #2854); the fenced-store refusal names that route.
