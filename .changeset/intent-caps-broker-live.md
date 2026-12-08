---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

The pending-intent caps can give way for a broker-live app (B18, K-74), behind a switch that is off by default. New in the kernel: `intentCapsLifted`, `INTENT_CAPS_BINDING`, `INTENT_CAPS_BROKER`, `MAX_PENDING_BROKER_LIVE_REQUESTS`, `MAX_PENDING_BROKER_LIVE_BYTES`, `PENDING_INTENT_LOAD_SQL`, `pendingIntentLoadOf`, `brokerLiveRoomRefusal` and `assertBrokerLiveRoom`.
A scope told `live` for production's broker under `SUBSTRAT_INTENT_CAPS=broker` refuses at 256 pending rows of any kind or 16 MiB of their stored bytes, not at `MAX_PENDING_PLATFORM_REQUESTS` or `MAX_PENDING_CONNECTOR_DISPATCHES`. That ceiling keeps the drain's unpaged read within one Durable Object RPC. Shadow, off and named environments keep the 32.
The pure host's switch is `intentCaps: 'broker'`. `assertPlatformRequestRoom` takes an optional ceiling.
The broker shadow suite holds 33 intents admitted when live and refused in shadow or a named environment.
The uploader binds the switch for the apps `intentCapsBrokerApps` selects, never for the issuer-mail app.
