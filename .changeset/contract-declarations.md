---
'@substrat-run/contracts': minor
---

An app can declare the contracts it defines, offers and uses, and that it is a plugin, in its model: `appContractsOf` renders them for `emitModel`, and `emittedModel` refuses a malformed contract name, a schema outside the comparable subset, and a plugin that uses no contract. Nothing binds an install on them yet.
