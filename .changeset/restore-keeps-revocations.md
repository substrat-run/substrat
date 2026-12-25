---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
---

A directory restore keeps every connection revocation the directory holds: a connection revoked after the copy was taken stays revoked, with no credential, connector state or live grant (#4828). The scope-host suite holds it, and its twin, on both adapters.
