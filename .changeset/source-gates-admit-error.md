---
'@substrat-run/control-plane-api': patch
---

A storage connection whose last use failed (status `error`) still serves read links, processing, uploads and the mode door, and its open uploads are still ended; only a withdrawn or lapsed connection is refused. The next good use sets it active again, as before.
