---
"@substrat-run/contracts": minor
"@substrat-run/builder": minor
---

A project can have the platform build run its own `typecheck`, `test` and `lint:boundaries` scripts before a release (#2956). `"substrat": { "checks": "run" }` in the vertical's package.json runs whichever of the three it declares, as the build user after the install and the workspace build; the first that fails or runs past its limit stops the release and names the script. `{ "checks": { "skip": "<why>" } }` records the skip and its reason instead. The verdict is `origin.checks` on the version (`versionOrigin` in contracts). A project that declares neither builds as before.
