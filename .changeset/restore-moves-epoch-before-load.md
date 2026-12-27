---
'@substrat-run/adapter-sqlite': patch
'@substrat-run/control-plane-api': patch
---

A restore that will owe an erasure moves the scope's erasure epoch before it loads, and a refused move refuses the restore. A deployment that serves between its load and the erasures moves it again once they are done, and owes the subjects it could not erase in the directory.
