---
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
'@substrat-run/billing': patch
'@substrat-run/builder': patch
---

A scope no longer keeps its own sweep reports for good. A report that has landed on the platform is deleted from the scope after seven days, a bounded batch at a time. Every other platform request is kept as before.
