---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

The pending-intent caps can stop refusing for a broker-live app (B18, K-74), behind a switch that is off by default: `intentCapsLifted`, `INTENT_CAPS_BINDING` and `INTENT_CAPS_BROKER` in the kernel.
A scope told `live` for production's broker skips `MAX_PENDING_PLATFORM_REQUESTS` and `MAX_PENDING_CONNECTOR_DISPATCHES` under `SUBSTRAT_INTENT_CAPS=broker`. Shadow, off and named environments keep the refusal.
The pure host's switch is `intentCaps: 'broker'`.
The broker shadow suite holds 33 intents admitted when live and refused in shadow or a named environment.
The uploader binds the switch for the apps `intentCapsBrokerApps` selects, never for the issuer-mail app.
