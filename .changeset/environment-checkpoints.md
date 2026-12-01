---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/cli": minor
"@substrat-run/docs": patch
"@substrat-run/dashboard": patch
"@substrat-run/demo-notes": minor
"@substrat-run/demo-ticket0": minor
---

A serve into a named environment is judged by the migration and permission checkpoints against the version that environment serves, not production's (D-83). A change to either is refused until it is acknowledged for that serve (`substrat environment serve <name> --version <id> --ack-permissions --ack-migrations --review <token>`), and the acknowledgement is recorded with that environment's serve alone: one given in another environment, or on a promote to production, never counts. A promote to production is unchanged.
