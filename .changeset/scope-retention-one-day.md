---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane': patch
'@substrat-run/console': patch
---

An archive retention window of `0` days reads as no window, in the sweep and in the directory that arms the reap alike (`scopeRetentionDays`), as the sweep takes no copy.
