---
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

Staff can read whether the dashboard holds the key its own directory's secrets were sealed under: `GET /api/secret-box/canary/dashboard` answers `yes`, `no` or `cannot-say`.
