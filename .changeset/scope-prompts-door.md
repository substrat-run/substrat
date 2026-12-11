---
"@substrat-run/contracts": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

A script's scopes, sweeper and delivery broker ask for a drain over a binding that names the app, where the uploader gives one, instead of with the shared credential (K-58 step 6, #3374). Off until `SCOPE_PROMPTS_SERVICE` is set.
