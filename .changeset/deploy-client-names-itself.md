---
"@substrat-run/contracts": minor
"@substrat-run/cli": patch
"@substrat-run/control-plane-api": patch
---

contracts: `DEPLOY_CLIENT_HEADER`, `deployClientHeader` and `deployClientOf`, the label a deploy client names itself with (D-66).
cli: `substrat push` names itself and its version on the deploy request.
control-plane-api: the deploy route writes one `deploy-build` line per build, accepted or waited for, with the client that asked.
