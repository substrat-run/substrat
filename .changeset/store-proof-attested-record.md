---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/router': patch
---

K-64 (#4187): a deployment's capability record names the platform host build its upload carried (`platformHost`), the directory answers it by script (`deploymentPlatformHostOf`, `createDeploymentHostReader`), and the router reads it to decide whether a store proof's confirmation came from platform code, for the apps `STORE_PROOF_ATTESTED` names (off by default).
