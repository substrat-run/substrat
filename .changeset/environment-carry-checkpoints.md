---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/cli": minor
"@substrat-run/docs": patch
---

A push to a named environment that has never served from a script of its own (`preview create --tag <name>`) is now judged by the migration and permission checkpoints against the version its preview serves, before anything is copied (D-83). Answer a refusal with `--version-id <id> --ack-permissions --ack-migrations --review <token>`, which binds the version already pushed. The acknowledgement is recorded with that environment's bind alone. Production and ordinary previews are unchanged.
