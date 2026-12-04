---
"@substrat-run/control-plane": patch
"@substrat-run/adapter-cloudflare": patch
---

Add `DELIVERY_BROKER_LIVE_TENANTS` for production installs whose running version has the platform broker, without replacing existing live selectors. It defaults to off and accepts only explicit tenant IDs. Apps without verifiable broker support keep their previous delivery mode.
