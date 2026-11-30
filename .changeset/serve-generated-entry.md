---
'@substrat-run/cli': minor
'@substrat-run/contracts': minor
'@substrat-run/model-emit': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/demo-todo': patch
'@substrat-run/docs': patch
---

`substrat serve` runs a vertical's generated worker entry locally, in workerd under the project's own wrangler, as the platform runs it: one scope provisioned and seated with its sample world, sign-in at the dev issuer, and mail written to `.data/outbox`. The Todo demo runs this way and no longer has a node dev server. Contracts exports the dev node's ids the generated entry answers from (`DEV_NODE_TENANT_ID`, `DEV_NODE_SCOPE_ID`) and the outbox mail files (`outboxMailOf`, `outboxMailSettlement`), which adapter-sqlite's `devMailOutbox` now writes through.
