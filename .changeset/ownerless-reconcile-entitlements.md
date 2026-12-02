---
"@substrat-run/vertical-host": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane-client": minor
"@substrat-run/cli": minor
---

A key granted after an install was provisioned now reaches the install's scope when the vertical keeps no owner of record. The reconcile that the sweep and `substrat scope provision` run for such a vertical refreshes the scope's entitlements, but only where the scope already enforces them. A scope's health answer now carries the keys projected into it. `substrat scope status` lists them next to the workspace's keys and names any difference, and `substrat entitlements grant` and `revoke` say how to apply the change to running installs (#3721).
