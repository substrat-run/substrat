---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane-client': patch
'@substrat-run/cli': patch
'@substrat-run/control-plane': patch
---

A promote's people-master step that a failure stops partway still answers the bindings it wrote before it, the install it failed on and the installs it did not try (`peopleBindings.notTried`), and `substrat promote` prints all three.
