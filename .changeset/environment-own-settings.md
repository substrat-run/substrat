---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/cli': minor
---

A named environment has settings of its own (D-83, #3530). A person gives it a value for a setting the version it serves declares, neither a secret nor a model choice, with `substrat environment set <name> KEY=value` (`PUT /verticals/:slug/environments/:name/settings/:key`, `DELETE` or `substrat environment unset` to stop delivering it; `HostAdmin.setEnvironmentSetting`, audited with the key and never the value). It is delivered to the environment's scope at once and again on every serve, after what the app carries from production (`previewCarry`), so its own value wins, and production never sees it. `substrat environment ls` lists the keys. New in contracts: `setEnvironmentSettingBody`, `ENVIRONMENT_SETTINGS_MAX`, `ENVIRONMENT_SETTING_VALUE_MAX` and `settings` on an environment; in the kernel: `setEnvironmentSettingIn` and `APP_ENVIRONMENT_SETTINGS_COLUMNS`.
