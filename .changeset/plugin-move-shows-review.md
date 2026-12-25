---
'@substrat-run/dashboard': patch
'@substrat-run/control-plane-api': patch
---

Moving an app to a newer major shows the install review of that major first, in the move's own dialog: the roles and keys it holds, the registry rows beyond roles, what the install grants its admin, the hosts, connectors, dependencies and contracts it declares, the apps it names and the facts that could not be read (D-84, #3614). The move binds what was reviewed: it sends the reviewed version and the review's digest, and the control plane refuses with `install_review_stale` when a release published since would be bound instead. An unreadable review allows no move, and the dashboard route requires the review itself. Deploy the control plane before the dashboard: an older control plane rejects the new `review` field.
