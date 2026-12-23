---
"@substrat-run/control-plane-api": patch
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/contract-tests": patch
"@substrat-run/control-plane": patch
---

A promotion-history row from a retired channel no longer stops the archive-script retention or the pruned-marks route. Both keep every version such a row names. `HostAdmin` gains `listStoredChannelHistory`, the history as stored.
