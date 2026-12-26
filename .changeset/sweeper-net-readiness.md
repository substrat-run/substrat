---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': patch
---

adapter-cloudflare: with `SUBSTRAT_SWEEP_NET` bound, a scope whose alarm had lost due work, or that `compare` counts missed, writes a `substrat:sweep-net` row with the reason to its sweep record; a net starts only from a visit in the pulse window, so the scope still pulses for the dashboard; a lifted hold the pass re-arms counts as lost work; the drain says a lost executor retry it re-armed itself, where only the retries are the alarm's (K-69).
control-plane-api: the platform entry carries that sweeper.
