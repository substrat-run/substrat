---
"@substrat-run/kernel": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/control-plane-api": patch
---

A next alarm is set also where an earlier one stands unfired: every alarm is set through one rule, a run that succeeds and ends with its own time standing as the alarm sets it again for after that time, and an alarm standing more than 30 seconds past is set again for now. The checks that ask whether an object is armed at all take an alarm standing more than 30 seconds past as none.
