---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/control-plane-api": minor
---

`GET /meters/cost-anomalies` (staff, `readCostAnomalies`): a Durable Object class's rows read and written per closed UTC day, each against the day before and against a ceiling (`COST_ANOMALY_THRESHOLDS`: 5× the day before from a floor, or over 2 billion read or 40 million written in a day). `CostDayFilter` takes `dimensions`, so the read asks for those two dimensions alone.
