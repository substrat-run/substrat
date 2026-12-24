---
'@substrat-run/dashboard-web': patch
'@substrat-run/dashboard': patch
---

The catalog, Domains, and the health, traffic and metrics on Overview, Apps, an app's header and Pulse stay current while the tab is visible, without a reload. A domain that finishes verifying shows as active by itself; telemetry is asked for every two minutes, and nothing is asked for while the tab is hidden.
