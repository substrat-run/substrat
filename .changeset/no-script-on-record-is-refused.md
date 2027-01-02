---
'@substrat-run/control-plane-api': patch
---

Binding an install with no script on record to a version, or rebinding it onto another app, answers 409 and says how to serve it first. A failed read of an app's serving script, prod channel or manifest reaches the caller.
A first install is bound before it comes up. `adopt-serving` serves an install that names its app without the team's prefix, and puts the registered name on its record.
