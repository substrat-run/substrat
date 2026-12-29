---
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane-client": patch
"@substrat-run/cli": patch
---

A promote that cannot move one install, because the app at one end was built before a copy could carry a value the install holds, names it in `installsNotMoved` with the reason and moves the rest.
