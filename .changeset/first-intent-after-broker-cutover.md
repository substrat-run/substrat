---
"@substrat-run/adapter-cloudflare": patch
---

Check the control plane's mode before handing off new intents from a scope still in shadow. An intent queued just after a live switch can now reach the broker's live receiver before the scope's next scheduled wake.
