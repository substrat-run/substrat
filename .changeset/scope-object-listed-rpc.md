---
'@substrat-run/adapter-cloudflare': minor
---

`defineScopeDO(modules, ops, { rpc: 'listed' })` serves a scope as its own Durable Object behind a prototype that holds only the scope's listed RPC methods (`SCOPE_RPC_METHODS`) and the hooks the runtime calls (`fetch`, `alarm`, the WebSocket handlers). The scope class's internal helpers are then not RPC methods. Opt-in: without the option, `defineScopeDO` returns the scope class as before.
