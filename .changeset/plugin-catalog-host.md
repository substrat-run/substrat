---
"@substrat-run/contracts": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/dashboard": patch
---

The install catalog marks a plugin (D-84): a push whose model declares `plugin: true` records `plugin` on the app's registry row, and the tenant plane's `listCatalog` carries it. Behind `PLUGIN_CATALOG_HOST_FILTER=on` on the dashboard, off by default, a team's New-app catalog lists a plugin only where an active install offers every contract it uses, as the install preflight plans it.
