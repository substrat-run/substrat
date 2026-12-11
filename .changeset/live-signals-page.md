---
'@substrat-run/app-client': minor
'@substrat-run/cli': minor
---

app-client: a page opens the signal socket when its scope offers one, asks again for a read its scope says changed, and leaves a read the scope watches fully off the interval. cli: `substrat serve` passes a WebSocket upgrade through to the vertical, and `SUBSTRAT_READ_SIGNALS=on` turns the signals on locally.
