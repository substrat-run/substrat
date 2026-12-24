---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A routed event to a vertical-defined connector goes through the scope's own connection bound to it, so an own connection left unbound (after an account change) no longer shadows it, and an event may name one of several bound connections by a top-level `connectionId` in its payload; naming one the scope has not bound is refused in the same words whatever it is. An event that names none from a scope with several of its own bound is dispatched exactly as before, with a warning naming the app and the count.
