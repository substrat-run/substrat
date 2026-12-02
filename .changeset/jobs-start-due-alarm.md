---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

A module declares its jobs (`ModuleRegistration.jobs`: definition version, start key, payload schema), and an operation starts or joins a run with `ctx.jobs.start` inside its own transaction (D-85). A run records the definition version it started in. A declared run with no handler fails on its record rather than staying due. On a Durable Object scope the scope's own due alarm drives declared runs, not a pass over scopes. `jobStartContractSuite` holds both hosts to this.
