---
'@substrat-run/control-plane-api': patch
---

The wire walk writes nothing to a script that holds one of its settings as a secret binding, and says so (`secret-held`), since writing it as plain text would replace the secret. A verify failure's message now gives each differing name's binding types, expected and read, so a changed type reads apart from another value.
