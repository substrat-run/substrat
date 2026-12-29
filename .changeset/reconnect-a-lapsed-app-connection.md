---
"@substrat-run/control-plane-api": minor
---

A team's connection whose sign-in at the provider has ended can be connected again from the dashboard: `POST /tenants/:t/connections/:id/reconnect` answers the round's URL, and the round renews that connection for the account it already holds or stores nothing. A renewal grants no key.
