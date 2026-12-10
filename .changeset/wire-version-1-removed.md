---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/router": patch
"@substrat-run/control-plane": patch
---

The wire envelope's version 1 is gone from the platform (K-66, W9): the router and the control plane sign only version 2 whenever they sign, and the platform entry refuses a validly signed version 1 envelope as `version`. `WIRE_SIGN_VERSION` (both signers), `MCP_LINE_CALLER` (the router) and `WIRE_ENVELOPE_MIN` (the control plane) are no longer read; the MCP line's delivery always names its caller. Every upload and walk give `SUBSTRAT_WIRE_ENVELOPE_MIN=2` beside the key lists, for an entry built before this. Removed: contracts' `wireEnvelopeMinOf` and `wireUploadSettings`'s `envelopeMin`, control-plane-api's `platformWireVersionOf` and the signer's `version` setting.
