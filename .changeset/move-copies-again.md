---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane-client': patch
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
---

A move onto a serving script copies again when the scope was written to while it was being moved, at most three times with a short wait before each, and is then refused with the scope served as it was. Every copy is a move of its own, with its own lease. A promote names each install it left, also one whose copy was written to before it was served or whose move took longer than a move may, and goes on; `intact` marks one that is served as it was. A move whose bind landed and whose answer was lost is answered as made. `settleScopeScriptCopy` takes `ifPending`.
