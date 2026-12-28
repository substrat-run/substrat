---
'@substrat-run/adapter-cloudflare': patch
---

A scope's calls to the control plane that nobody waits on are bounded at about a minute, by a timer cleared when the call ends: the wake's kick and the platform drain kick no longer hang on a control plane that never answers.
