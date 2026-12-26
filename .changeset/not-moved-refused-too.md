---
'@substrat-run/cli': patch
---

A promote refused after the serve (an export break holding one install back) now also prints the installs it left behind for a marked copy, in the words a live promote uses, and `substrat push --json` names them under `installsNotMoved`.
