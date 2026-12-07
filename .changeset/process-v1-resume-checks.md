---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
---

Process v1, behind a switch that is off by default (`processResume`, `SUBSTRAT_PROCESS_RESUME=on`): a process checks the entity it holds on resume and fails when a write its hold admitted changed it; it then undoes its steps, except an undo that could replace that write, which is left as needs action while the others run. A process that holds nothing fails once its deadline (its start plus `holdMs`) passes, and undoes its steps.
