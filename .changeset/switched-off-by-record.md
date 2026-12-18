---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

K-70: a scope's system and peer switch status read explains a module or peer that is off (who switched it off, why, when) from the switch's own record (`switchedOffByOf`), never from the admin log, so the explanation stays however much of the log is kept.
