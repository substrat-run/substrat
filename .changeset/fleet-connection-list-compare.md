---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

K-68: the fleet's connection list (`GET /connections/health` naming no tenant) has its own switch, `DIRECTORY_CONNECTION_LIST`, off unless set. Under `compare` the directory's copy answers and the lake's list is compared after the answer, at most one comparison at a time and one a minute per isolate, each given 20 s, the difference logged as counts. Under `lake` the lake answers, as `DIRECTORY_FLEET_LISTS=registry` used to make it. `DIRECTORY_FLEET_LISTS` no longer moves the connection list.
