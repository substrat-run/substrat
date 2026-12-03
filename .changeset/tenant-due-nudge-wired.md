---
"@substrat-run/control-plane": patch
"@substrat-run/adapter-cloudflare": patch
---

Run K-69's tenant due nudge from the control plane's scheduled pass behind `TENANT_DUE_INDEX_NOTES=on` (off by default): at the head of each pass, before the handoff checks, the tenants the index selects as overdue past the hour (at most 500 a pass) are asked to re-check themselves, and one line logs the index's lag and what the nudge did. The handoff checks stay as the reserve and rescue whatever the nudge did not reach. The nudge's own description now says where it runs.
