---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/dashboard": minor
"@substrat-run/control-plane": patch
---

A platform build has a page in the dashboard, and its check runs on GitHub link to it (#2957). It shows the steps, how long each took and how the build ended, and follows a build that is still running. What the build printed is shown to people who can manage the team's apps. The control plane answers it at `GET /tenants/:tenantId/builds/:buildId`.
