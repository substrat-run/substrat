---
"@substrat-run/control-plane-api": patch
"@substrat-run/kernel": patch
---

The platform sweep's errors carry the status and code of the failure beside its text. The failure mail names each failed unit by its id, status and code and by its app, module or operation where the platform declares the name, and the pass's log line holds the reason. An app's refusal is kept to 2000 characters, also where the control plane relays it as its own answer.
