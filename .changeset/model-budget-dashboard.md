---
'@substrat-run/dashboard': minor
'@substrat-run/dashboard-web': minor
---

The dashboard shows and raises an app's daily model budget (D-101), on the app's overview: today's figure and where it comes from (the platform's default named with its size), the raise in force and when it ends in UTC, a form for gigabytes a day through a day at most seven days ahead, and "End the raise now" while a raise runs. A new key, `dashboard:model-budget`, held by `owner` and `admin`, is asked of the caller before the plane is called (`dashboard/authorize-model-budget`, which no staff session passes); a team that predates it gets it on its next request. The routes are `GET` and `PUT` on `/apps/{scopeId}/model-budget`, answering the plane's figures with its `default`; the `PUT` takes a raise or `{ bytesPerDay: null }`, never the standing figure, and the plane's sentence is shown when it refuses a raise. Audit › Activity reads a change as "changed the daily model budget of" the app.
