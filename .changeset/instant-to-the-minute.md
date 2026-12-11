---
"@substrat-run/contracts": patch
---

`instant` takes a time written to the minute (`2026-12-11T09:00Z`) whatever zod your lockfile resolves, and gives it back with its seconds. From zod 4.5 it was refused.
