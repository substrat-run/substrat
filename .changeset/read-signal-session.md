---
'@substrat-run/kernel': minor
'@substrat-run/contract-tests': minor
'@substrat-run/adapter-cloudflare': patch
---

The signal socket's session (`ReadSignalSession`) moves into the kernel, so every host that opens a signal socket answers a page the same way; `readSignalsContractSuite` holds a host to it. No change to what a page hears.
