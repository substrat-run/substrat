---
"@substrat-run/demo-auth-server": patch
"@substrat-run/control-plane": patch
"@substrat-run/docs": patch
"@substrat-run/boundary-lint": patch
---

A hosted Auth Server asks for its mail by writing (#3374, decision (e)): password resets, verification mail, invitations and sign-in codes are intents in the issuer's own journal, which the platform's drain sends and clears once each settles. Platform sign-in's self-heal no longer presents the shared credential: the control plane accepts the caller the dispatch proves instead.
