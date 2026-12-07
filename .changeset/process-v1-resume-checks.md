---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
---

Process v1, behind a switch that is off by default (`processResume`, `SUBSTRAT_PROCESS_RESUME=on`): a process checks the entity it holds on resume, failing and undoing its steps when a write its hold admitted changed it, and a process that holds nothing fails once its deadline (its start plus `holdMs`) passes.
