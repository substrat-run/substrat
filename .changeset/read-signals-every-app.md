---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/cli': minor
---

Signals for reads are on by default (K-78). The control plane's `VERTICAL_READ_SIGNALS` now selects every app when it is unset, and `off` turns them off for every app at its next upload; `all` and a list of app IDs keep their meaning, and a value it cannot read still selects none. `readSignalsApps` reads it so, and `READ_SIGNALS_OFF` names the stop value. `substrat serve` serves every app with signals on unless started with `SUBSTRAT_READ_SIGNALS=off`. A platform worker's own scopes are still not bound, the node host's `readSignals` stays off by default, and a page still asks on its interval for every read no open socket has confirmed. Takes effect at each app's next upload.
