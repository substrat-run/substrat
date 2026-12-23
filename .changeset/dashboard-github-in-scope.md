---
"@substrat-run/dashboard": patch
---

Behind `DASHBOARD_GITHUB_IN_SCOPE`, off by default, the team's dashboard scope holds its GitHub connections: reads copy them in from the dashboard's own directory and open them there, a revoke is carried once and never undone, and the install callback asks the right to connect again before it writes.
