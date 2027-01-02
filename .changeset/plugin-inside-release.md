---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/cli": minor
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
---

`substrat.plugin` in package.json: a plugin's release also carries its module and its facts for its host app's script. The push and the control plane judge them, the version's own script keeps them, and the app itself is served without them. Nothing runs them yet.
