---
'@substrat-run/dashboard': patch
---

Moving an app to a newer major shows the install review of that major first, in the move's own dialog: the roles and keys it holds, what the install grants its admin, the hosts and connectors it declares and the apps it names (D-84, #3614). It is read from the control plane's review and shown only when it is the review of exactly the version the move goes to; no move is refused on it.
