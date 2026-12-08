---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': minor
---

The pending-intent caps can give way for a broker-live app (B18, K-74), behind a switch that is off by default. New in the kernel: `intentCapsLifted`, `INTENT_CAPS_BINDING`, `INTENT_CAPS_BROKER`, `MAX_PENDING_BROKER_LIVE_REQUESTS`, `MAX_PENDING_BROKER_LIVE_BYTES`, `PENDING_INTENT_LOAD_SQL`, `pendingIntentLoadOf`, `brokerLiveRoomRefusal` and `assertBrokerLiveRoom`.
A scope told `live` for production's broker under `SUBSTRAT_INTENT_CAPS=broker` refuses at 256 pending rows of any kind or 4 MiB of their stored bytes, not at `MAX_PENDING_PLATFORM_REQUESTS` or `MAX_PENDING_CONNECTOR_DISPATCHES`. That ceiling keeps the drain's unpaged read within one Durable Object RPC. Shadow, off and named environments keep the 32.
4 MiB stored is at most 24 MiB once the vertical's pending route serializes it as JSON, which leaves room for the serialized string and the control plane's buffered body in one Worker.
A routed connector delivery on such a scope stops short of a reserve kept for the module's own intents (`BROKER_LIVE_MODULE_RESERVE_ROWS`, `BROKER_LIVE_MODULE_RESERVE_BYTES`, `brokerLiveRoutedRoomRefusal`), so a connector backlog still never refuses `ctx.requestPlatform`.
New in contracts: `MAX_PLATFORM_REQUEST_KIND_BYTES` (256). `ctx.requestPlatform` refuses a longer `kind`, in UTF-8 bytes, in every scope, as a parse failure.
The pure host's switch is `intentCaps: 'broker'`. `assertPlatformRequestRoom` takes an optional ceiling.
The broker shadow suite holds 33 intents admitted when live and refused in shadow or a named environment.
The uploader binds the switch for the apps `intentCapsBrokerApps` selects, never for the issuer-mail app.
