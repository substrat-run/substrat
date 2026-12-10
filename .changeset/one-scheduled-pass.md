---
"@substrat-run/control-plane": patch
---

The scheduled pass runs one at a time and once per cron slot: a slot delivered again beside a later one does nothing and logs one line (#4189).
