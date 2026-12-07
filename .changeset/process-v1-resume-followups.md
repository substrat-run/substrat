---
"@substrat-run/kernel": patch
"@substrat-run/adapter-sqlite": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/contract-tests": patch
---

A process hold counts only the writes an operation keeps, so a write a rolled-back `ctx.atomic` undid neither refuses the operation nor marks the process changed. Under the resume switch, a step of a process that holds nothing is refused in its own transaction once the deadline has passed, and a parked run waits for a recorded deadline only while the switch is on.
