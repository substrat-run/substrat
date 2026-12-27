---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

The platform's scope sweeper, under the net's `on`, sleeps to its earliest net mark once every scope on its roster holds one, instead of waking every two minutes only to skip them all. A scope noted meanwhile, or the first call after a new version, brings it back within two minutes. A sweeper a vertical wires itself keeps its interval (`sleepToNet`, off unless said).
