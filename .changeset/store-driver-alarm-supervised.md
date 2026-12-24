---
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

A store driver behind the supervised store entry keeps its alarm: `ctx.storage.setAlarm` works as before, and the supervisor holds the object's one alarm (D-70, part 2). Still off unless the control plane's `STORE_LOADED_ISOLATES` is on.
