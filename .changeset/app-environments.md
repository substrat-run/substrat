---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/cli": minor
"@substrat-run/control-plane": patch
---

An app has environments (D-83, #3530 step 3): production, which every app has and which is what runs today, and each name its owner puts on a tagged, pinned preview. `substrat environment ls`, `add <name>` and `rm <name>` and `GET/POST/DELETE /verticals/:slug/environments` list, name and unname them; `HostAdmin.listEnvironments` answers production first with no step by anyone. A named environment's preview stays pinned and is not reaped until the name is taken off. A command that names no environment still means production.
