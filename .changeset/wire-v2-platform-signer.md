---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

K-66: the control plane signs envelope version 2 (the actor `platform`) behind its own `WIRE_SIGN_VERSION`, refusing a call it cannot sign that way; and a deployment can refuse version 1 (`SUBSTRAT_WIRE_ENVELOPE_MIN`, refused as `version`), given by uploads and the fleet walk only while the control plane's `WIRE_ENVELOPE_MIN` is `2`. Both are off by default.
