---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/vertical-host": patch
"@substrat-run/router": patch
"@substrat-run/control-plane": patch
---

The wire envelope has one version, `substrat-wire/2` (K-66, W9). The router and the control plane sign it whenever they sign, and the platform entry refuses a version 1 envelope as `malformed`. `WIRE_SIGN_VERSION` (both signers), `MCP_LINE_CALLER` (the router) and `WIRE_ENVELOPE_MIN` (the control plane) are no longer read; the MCP line's delivery always names its caller. An app whose entry predates version 2 is held at `dual` until it is pushed again. Removed from contracts' `wire-signing`: `WIRE_ENVELOPE_VERSIONS`, `WireEnvelopeVersion`, `WIRE_SIGNED_VERSION_DEFAULT`, `wireEnvelopeTag`, `wireEnvelopeMinOf`, `WIRE_ENVELOPE_MIN_VAR`, `v` on the claims and the signer's input, an expectation's `minVersion` and the refusal reason `version`; from control-plane-api: `platformWireVersionOf` and the signer's `version` setting. `version2-preflight` also holds on any envelope refused in the cutover window outside client noise, and on counts it cannot judge (absent, unread, sampled or cut short).
