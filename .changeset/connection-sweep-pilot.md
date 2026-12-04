---
"@substrat-run/control-plane": patch
"@substrat-run/adapter-cloudflare": patch
---

Allow one connector connection to use its own sweep alarm with `CONNECTOR_SWEEP_OWNER=connection:<id>`. The pass still takes other connections and covers an unavailable pilot alarm. The pilot log identifies which path recorded its result.
