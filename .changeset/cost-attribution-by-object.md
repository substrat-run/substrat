---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/console': patch
---

The Cloudflare cost rollup attributes a tenant's own platform object (its directory, named `tenant:<id>`) to that tenant (`object`), and the objects that hold no scope in a script only one tenant's scopes run in (sweeper, delivery broker, config, identity) to that installation (`installation`), stored history included. Both show per tenant in the console's platform cost, split by how each cost was attributed, and neither is in any tenant's price, allowance or charge.
