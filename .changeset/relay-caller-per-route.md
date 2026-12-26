---
'@substrat-run/control-plane': patch
---

The relay's caller requirement can be turned on per route: `RELAY_REQUIRE_CALLER` also takes a comma-separated list of relay route paths, as the up-call line writes them; an unknown name is warned about and the names beside it still hold.
