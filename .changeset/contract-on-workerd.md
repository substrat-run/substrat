---
'@substrat-run/contract-tests': patch
---

The store-proof module makes its staff actor on first use instead of at module load, so the suite's fixtures load on a runtime that refuses random values in a module's global scope.
