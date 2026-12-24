---
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

The Auth Server's platform sign-in self-heal says it is made on the proven caller alone (`SOCIAL_RELAY_SELF_PROVEN_HEADER`). The control plane refuses such a call it cannot prove, and an upload no longer counts a bundle carrying the mark as making the `social-relay-self` up-call on the shared credential (K-58 step 7).
