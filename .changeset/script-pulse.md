---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/contracts': patch
'@substrat-run/kernel': patch
---

A script's sweeper reports the scopes it reached with nothing due in one report a window, naming each, instead of one report, one drain and one access-log read per scope; the control plane holds each as its liveness stamp.
