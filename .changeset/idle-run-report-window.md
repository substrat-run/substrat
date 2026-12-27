---
'@substrat-run/contracts': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

A scope files a schedule's idle ok run at most once an hour instead of once in ten minutes when its sweeper says it pulses a scope whose pass ran only such runs, and ten minutes otherwise. A scope whose pass ran only idle runs is named in the script's liveness pulse, so the sweeper's liveness no longer depends on the filed row. A failed run, a run that did something and a new version are still filed at once.
