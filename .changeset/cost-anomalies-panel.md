---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/console": patch
---

`GET /meters/cost-anomalies` (staff, `readCostAnomalies`): a Durable Object class's rows read and written per closed UTC day, and what each class, script and the whole day cost at list price, each against the day before and against a ceiling (`COST_ANOMALY_THRESHOLDS`: 3x the day before from a floor, or over a ceiling in rows or USD). The rollup gains a `dispatch_scripts` cost dimension, one platform row a day holding the dispatch namespace's script count (`CloudflareUsageDay.dispatchScripts`, read when the reader names `dispatchNamespace`), and the reading shows each day's share of Workers for Platforms' script fee beyond the 1 000 included scripts (`wfpScriptFeeOf`).

The control plane's scheduled pass judges each newly read closed day (`cost.jump`): a class, script or the whole day at 3x the day before or over its USD ceiling is filed once as an ops-failure row, which the staff failure digest mails to `STAFF_ALERT_EMAIL`. The console's Meters page shows the jumps and the dispatch namespace's scripts and script fee per day.
