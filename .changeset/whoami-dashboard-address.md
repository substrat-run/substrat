---
'@substrat-run/cli': minor
'@substrat-run/dashboard': patch
---

`substrat whoami` prints each workspace's dashboard address, read from the dashboard's new team `about` route, since the dashboard addresses a team by a slug of its own. The dashboard's install page takes `?app=<slug>` and opens on that app's Configure step.
