---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/console": patch
---

The console's Meters page draws cost and billing per day above its tables: stacked bars by tenant, Cloudflare cost class or app, or cost against billed, over 7, 30 or 90 days. `GET /meters/platform-costs` carries the per-day cuts by class and app (`series`), optional on a plane from before it.
