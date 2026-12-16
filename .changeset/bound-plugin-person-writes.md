---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/cli": patch
"@substrat-run/contracts": patch
"@substrat-run/vertical-host": patch
---

Use the plugin's live people binding to authorize direct peer writes for a person under D-96. Deploy the directory and router before rebuilding a dependent that relies on writes from its bound master. The local serve broker marks calls from the served people master.
