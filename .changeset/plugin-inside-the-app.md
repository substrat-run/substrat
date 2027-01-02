---
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": patch
"@substrat-run/vertical-host": minor
---

An app can hold a plugin inside it: platform routes that install, copy, load back, remove and delete a plugin's scope (`/internal/plugins/…`), and `door.peerAs` answers a contract of such a plugin in the script, as the person signed in. Off: nothing puts a plugin in a script yet. A plugin's facts carry each offered contract's operations, what each answers, and its keys; the door hands on only an answer the contract declares.
