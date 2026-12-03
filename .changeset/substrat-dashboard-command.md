---
'@substrat-run/cli': minor
'@substrat-run/dashboard': patch
---

`substrat dashboard <path>` reads one of the dashboard's team routes as JSON with your browser login (`substrat dashboard apps`, `substrat dashboard apps/<appId>/members`). Reads only: the dashboard accepts the CLI's login on its team routes for `GET` and refuses any other method with it. The Substrat pane in Claude uses it for an app's traffic, people and settings.
