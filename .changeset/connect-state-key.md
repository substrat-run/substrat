---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

Connectors: a provider consent round's signed state now has a dedicated key, `CONNECT_STATE_KEY`, set to the same value on the control plane and the dashboard. `signConnectState` and `verifyConnectState` take a `ConnectStateKeys` object (`connectStateKeysOf(env)` reads one from a worker's env), and refuse a key that is unset, shorter than 32 characters or equal to another secret the worker holds (`secrets.mjs check` and `push` refuse the same); consent rounds then answer "not configured" (503). The uploader never gives the key to a pushed vertical, and the deploy check refuses a vertical declaring a binding of that name. State minted before this release no longer verifies: a mailed connect link shows "no longer accepted", and its sender mints a new one. Set the key on both workers before deploying (`secrets/README.md`).
