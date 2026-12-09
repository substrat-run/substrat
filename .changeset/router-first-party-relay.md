---
"@substrat-run/router": patch
---

The supervisor relay entrypoint admits an app only while `SUPERVISOR_RELAY_FIRST_PARTY_APPS` names it exactly (#3491). Unset, as it ships, the router admits no app, as before.
