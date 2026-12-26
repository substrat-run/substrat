---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/vertical-host": patch
---

The route that reads one person's data in a scope (`read-subject`) is held by the supervisor like the other routes. The platform's calls to it are held: with the signed relay on, it is admitted only for the arguments it was signed for.
