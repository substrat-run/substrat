---
"@substrat-run/kernel": patch
"@substrat-run/adapter-cloudflare": patch
---

A next alarm is set also where an earlier one stands unfired: every alarm is set through one rule, a due time set twice in one instant goes after the first, and an alarm standing more than 30 seconds past is set again for now.
