---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/contracts': minor
---

A scope takes its outbox prune over from the platform's pass only after its own alarm has judged it once with the subscribers it has now; until then the pass prunes it. A push records whether an app's code does this (`platformLakePruneJudged`), and an older version stays with the pass.
