---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

A module declares its jobs (`ModuleRegistration.jobs`: definition version, start key, payload schema), and an operation starts or joins a run with `ctx.jobs.start` inside its own transaction (D-85). A run records the definition version it started in. A declared run with no handler fails on its record rather than staying due. On a Durable Object scope with `SUBSTRAT_PURGE_DUE=event` on, once the sweeper's pass has handed the scope its due work, the scope's own due alarm drives declared runs; with the switch off the sweeper's pass drives them, as it does every job run. `jobStartContractSuite` holds both hosts to the start and the drive through `runDueJobs`; the alarm wiring is held by adapter-cloudflare's workerd alarm tests.
