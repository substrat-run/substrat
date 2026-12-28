---
'@substrat-run/adapter-cloudflare': patch
---

A scope's wake no longer waits without limit on the control plane's answer: the kick is bounded at about a minute, by a timer cleared when the call ends, and the optional time limit a caller passes goes through the same bound.
