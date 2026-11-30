---
'create-substrat': minor
'@substrat-run/builder': patch
'@substrat-run/docs': patch
---

A new project runs on a generated worker entry: `src/worker.generated.ts`, emitted from `substrat.entry` in its package.json by `substrat entry`, with `@substrat-run/model-emit` pinned as a devDependency. `POST /api/invoke` is a route of the project's own, in `src/entry-routes.ts`. The builder studio keeps laying down its generic entry, and the agent rules page describes the generated one.
