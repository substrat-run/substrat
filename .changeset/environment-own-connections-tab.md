---
'@substrat-run/dashboard': patch
'@substrat-run/dashboard-web': patch
---

A named environment's Settings → Integrations lists the connections its own scope holds, read-only, and says whether its outside-effects choice lets it reach them (#3530, D-83). The team's connections are production's and are never listed there, nor an install's own. New team route: `GET /apps/{scopeId}/environments/{name}/connections`, for the team that owns the app.
