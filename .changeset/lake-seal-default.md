---
'@substrat-run/control-plane': minor
---

K-74: the lake's payloads are sealed per subject unless `LAKE_PAYLOAD_SEAL` is `off`. Unset now seals; `off` ships payloads in the clear as before, and any other value is logged and read as sealed. A control plane with no wrapping key reads unset as sealed too, so a batch carrying personal data ships and stamps nothing, never the clear payload, until the key is set or the switch is `off`.
