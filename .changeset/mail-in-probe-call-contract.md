---
'@substrat-run/connector-mail-in': minor
'@substrat-run/control-plane': patch
---

Mail-in answers its probes over the one connector call contract: `runMailInCall` serves `probe` and `probe-candidate`, reading a stored address's state handed beside the call, and the control plane opens the address it is asked about by its minted tag, refusing any other. A pasted credential is still refused, and Test connection answers as before.
