---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

The platform's scope sweeper, under the net's `on`, sleeps to its earliest net mark once every scope on its roster holds one, instead of waking every two minutes only to skip them all. A scope noted meanwhile, a pass that was running then included, brings it back within two minutes, and so does the first call into an instance whose version, net switches or net mode differ from the ones it slept under. A sweeper a vertical wires itself keeps its interval (`sleepToNet`, off unless said).
