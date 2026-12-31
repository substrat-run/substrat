---
'@substrat-run/control-plane': patch
---

An app's serving script that could not be read is an error, never taken for an app that has none, so a call for a scope with no script on record does not go to another script.
