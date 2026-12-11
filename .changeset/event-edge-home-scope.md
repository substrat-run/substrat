---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane": patch
---

An event edge can reach the app's home scope where a tenant has several live installs, as a peer call already does (K-64, #3625), behind a setting that is off by default: `homeScopeEnds` on the cross-app sweep options (read by the sweep, the router kick and the edge health read) and `eventEdgeHomeScope` on both hosts (read by the replay lever). The control plane sets both from `EVENT_EDGE_HOME_SCOPE=on`. A second install is then told that its edge's events reach the home scope. Off, an end with several installs stays ambiguous and its edge runs nothing, as before.
