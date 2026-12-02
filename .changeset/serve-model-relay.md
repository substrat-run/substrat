---
'@substrat-run/cli': minor
---

`substrat serve` gives a project that declares `usesModels` real Workers AI through your `substrat login`, as `substrat dev` does (#3420): the served worker's vars point the model host's `cloudflare` row at a loopback relay over short-lived, workspace-scoped model access, with `--tenant` and `--no-models` as on `dev`. A key the deploy config's vars or `.data/serve/.dev.vars` already set is kept.
