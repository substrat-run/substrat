---
"@substrat-run/contracts": patch
"@substrat-run/kernel": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/vertical-host": patch
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

A preview acts as the app's service accounts: each push gives it the ones production recorded, and one the pushed version adds is made for the preview. Before, every route that acts as a service account answered 503 on a preview. The app's production version must run this release first.
