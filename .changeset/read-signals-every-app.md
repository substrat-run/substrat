---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/cli': minor
---

Signals for reads are on for every app (K-78). The uploader binds `SUBSTRAT_READ_SIGNALS=on` on every app's script at each upload, and `substrat serve` on every app it serves (it no longer runs one with signals off), so a page opens the signal socket of `GET /api/reads` wherever the app's adapter serves one. The control plane's `VERTICAL_READ_SIGNALS`, which named the apps it was bound for, is gone, and with it `readSignalsApps` and `READ_SIGNALS_SETTING`. A platform worker's own scopes are still not bound, and the node host's `readSignals` stays off by default. A page still asks on its interval for every read no open socket has confirmed. Takes effect at each app's next upload.
