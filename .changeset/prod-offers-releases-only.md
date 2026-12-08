---
'@substrat-run/contracts': minor
'@substrat-run/cli': patch
'@substrat-run/dashboard': patch
'@substrat-run/console': patch
---

Production is only ever offered a release. A version with a semver prerelease part (`0.23.1-pr-1048.2` from a PR preview, `-test.<run>` from the test environment) is a preview or test build. The dashboard's "Waiting for production" card, an app's Deployments tab, the console's promote dialog, `substrat status` and `substrat promote --review-only` no longer offer one, or default to one, as the next production version. A promote still warns about a schema change from a prerelease it crosses. New in contracts: `isPrereleaseVersion`.
