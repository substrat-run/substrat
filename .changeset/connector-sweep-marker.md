---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/contract-tests': patch
---

A connector sweep keeps its attempt as a marker in the connection's connector state instead of writing an attempt row before every sweep; a sweep that died is still written down as its attempt row, once, and waited out as before. An OK sweep that landed nothing may stand on the newest identical row for an hour (`mayRepeat` on a sweep-run entry); its times are in the marker (`readSweepMarker`), and the rule both hosts hold such an entry to is `SWEEP_REPEAT`. Keyed connector sweeps report what they landed. A sweep's `recordSweepRun` now hands back its write (`PromiseLike`), which the sweep awaits before it closes the attempt.
