---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane-client": minor
"@substrat-run/cli": minor
---

A prod promote of a release that changes which entitlement key its installs grant (one key dropped, another added) is now refused while a workspace it would move holds only the old key, because every operation of that workspace's installs would answer `not_found` afterwards. The refusal names the `substrat entitlements grant` that clears each workspace the caller may see. `acknowledge.entitlementChange` (`substrat promote --ack-entitlement-change`) promotes anyway (#3721).
