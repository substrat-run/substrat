---
"@substrat-run/adapter-cloudflare": patch
---

A supervisor whose scope code does not have a method it holds to the control plane's signed call refuses that call as unavailable, to be made again once the app is redeployed, instead of answering a plain failure. The routes the control plane calls into a vertical are counted against the ones the supervisor holds, so a new route cannot be added unheld unnoticed.

With the signed relay on, a call whose signed target names another scope than the one it is made at is refused, and the time the host took a carried switch-off at is held to the supervisor's clock like the other times the host stamps.
