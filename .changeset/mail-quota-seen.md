---
'@substrat-run/control-plane': minor
---

Staff can read the platform's mail over the last 24 hours against its daily quota (`GET /api/mail-quota`), and the failure digest says it once a day when that reaches 80%, before apps start waiting (#4374). Counts only, and only while the quota is set.
