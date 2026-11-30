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

A named environment can serve from a script of its own (D-83, #3530 step 4), so it can run another version than production without its data being copied on every push. `substrat environment serve <name> --version <id>` (`POST /verticals/:slug/environments/:name/serve`) uploads the version onto the environment's own script and moves its preview's data there once; every later serve, `preview create --tag <name>` included, replaces that script in place and moves only the version. `substrat environment rm <name> --delete-data` deletes an environment with its data. Production's script, installs and channel do not change, and a command that names no environment still means production.
