---
'@substrat-run/cli': minor
---

`substrat push --follow <buildId>` picks up a build the platform accepted (`--async-build`) after the push that asked stopped following it, and follows it to its version without building or uploading again; a push that stops following names the command.
