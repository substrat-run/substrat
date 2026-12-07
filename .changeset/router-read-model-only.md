---
'@substrat-run/router': patch
---

Routes and peer-call answers are read from the routing read model wherever the `ROUTES` namespace is bound, with the directory as the fallback for a key not published yet; the `ROUTE_READ_MODEL`, `ROUTE_READ_MODEL_DEFAULT` and `PEER_READ_MODEL` switches are removed and no longer read.
