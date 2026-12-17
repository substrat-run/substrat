---
'@substrat-run/control-plane': patch
'@substrat-run/vertical-egress': patch
---

The drain door and the public-read budget write one log line (the tenant and scope asked for, nothing else) when a script's binding names no app, so a binding that lost its props shows in the logs instead of only as a 503.
