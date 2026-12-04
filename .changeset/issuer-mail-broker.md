---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/demo-auth-server": patch
---

Give a selected Auth Server deployment a live mail broker behind an off-by-default control-plane setting. The broker reads mail intent status and kicks the existing sender through a service binding. Addresses and sign-in material stay in the issuer's journal.
