---
"@substrat-run/model-emit": minor
"@substrat-run/cli": minor
"@substrat-run/builder": patch
"@substrat-run/docs": patch
"@substrat-run/demo-auth-server": patch
---

The platform build refuses a release whose `model.json`, `openapi.json` or `PERMISSIONS.md` is not what its source emits, naming the file, its first differing line and the fix (D-76). `substrat surface [--check]` re-emits the three files, and `renderPermissionsMd` renders `PERMISSIONS.md` at the model-emit version a vertical pins.
