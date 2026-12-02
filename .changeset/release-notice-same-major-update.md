---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/vertical-host": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/dashboard": patch
---

An install of a listed app is told about the update it was given within the major its script serves, with K-33's badge and the date it landed, after its version pointer has caught up too (K-65, #3539). A release into an earlier major records the version it replaced and when (`released` on its `earlier_majors` entry); the newest major's update is the `prod` move onto what its script runs. `GET …/scopes/:scopeId/release-notice` answers `update.at`, the kernel exports `releaseNoticeVersionIds`, and the dashboard's notice names the date. No update from another major, none from before the install was created, and nothing for the installer to approve.
