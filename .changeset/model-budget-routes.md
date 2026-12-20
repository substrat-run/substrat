---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/control-plane': patch
'@substrat-run/vertical-egress': patch
---

The control plane holds an app's daily model budget per team (D-101). `GET /tenants/:t/apps/:app/model-budget` answers `{ bytesPerDay, standing, raise, default }`, where `bytesPerDay: null` means the default holds and `default` is the deployment's default figure. The control plane reads it from its `MODEL_GATE_DAILY_BYTES` with contracts' new `modelGateDailyBytes`, the rule the exit now applies to its own variable of that name, so the default a team is shown is the one applied (4 GB when unset). `PUT` with `{ bytesPerDay, until }` raises the figure until a time in the future at most 7 days ahead and replaces any raise in force; a later or past end is refused `422` with a sentence. `{ bytesPerDay: null }` ends the raise now. `until: null` sets the standing figure and `{ bytesPerDay: null, until: null }` clears it, both for staff only, and a team's credential sending either is refused `403`. `PUT` answers what `GET` does. The routes are on the tenant credential's routes, pinned by path, and absent from a builder's; an app the team runs no scope of answers `404`. Each `PUT` that changes something leaves one `setModelBudget` admin row with the app, the budget before and after, and the person the credential acts for; a clear of what is not set leaves none. A raise that has ended reads as gone and is cleared the next time its row is read or written, a row left with no figure is deleted, and each read is on the access log as `modelBudget`. Contracts add `modelBudgetView`, `modelBudgetAnswer`, `modelBudgetWriteBody`, `raiseUntilProblem`, `MODEL_BUDGET_RAISE_MAX_DAYS` and `modelGateDailyBytes`, and the admin action `setModelBudget`; the kernel adds `HostAdmin.modelBudget` and `setModelBudget` and the shared directory half (`APP_MODEL_BUDGETS_DDL`, `modelBudgetIn`, `setModelBudgetIn`). Both hosts hold the table `app_model_budgets`; on Cloudflare it is placed in the tenant's directory object (K-68). The control-plane client gains `modelBudget` and `setModelBudget`. The control plane's `ModelGateCalls.budget` now reads the directory's figure, so the exit's budget object applies a pair's standing figure and raise.
