---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

A container pass's public read that fails names its host alone, never its address, and a HEAD is no longer refused for the length it announces.
