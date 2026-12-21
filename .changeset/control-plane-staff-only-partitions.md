---
'@substrat-run/control-plane-api': patch
---

Only staff may deliver an auth server's partition switch (`substrat:partitions`): it is refused from any other credential at `/configure`, in an install's config and in a managed tenant's config.
