---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/vertical-host": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/dashboard": minor
"@substrat-run/dashboard-web": minor
---

The delivery broker's queue has two moves, each recorded in Audit: resume a paused receiver now (its next send is still the one test message, and a failure pauses it again for twice as long), and send a message waiting on its retry now (its attempts kept, never ahead of an earlier message with its ordering key). The dashboard offers both on an app's Data › Delivery page to the team's owner or admin.
