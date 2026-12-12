---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': minor
---

The control plane's `VERTICAL_READ_SIGNALS` (`all`, or exact app IDs) makes the uploader bind `SUBSTRAT_READ_SIGNALS=on` on the named apps' scripts, so their scopes open the signal socket. Unset binds nothing (#4361 row 6). The kernel exports the binding's name and value.
