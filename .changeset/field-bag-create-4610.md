---
'@substrat-run/contracts': patch
---

The field-bag concurrency rule no longer refuses a create: a `derive: 'create'`, or any operation whose input names no existing row by its id or natural key, loads without `concurrency`.
