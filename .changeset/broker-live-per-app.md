---
"@substrat-run/control-plane": patch
---

Allow delivery broker live rollout for one app at a time with an exact `<tenant id>:<registry app slug>` entry in `DELIVERY_BROKER_LIVE`. Removing the pair restores the ordinary drain for that app, while other apps keep their mode and existing tenant-wide entries continue to work.
