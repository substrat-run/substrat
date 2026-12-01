---
"@substrat-run/cli": minor
"create-substrat": minor
"@substrat-run/builder": patch
"@substrat-run/docs": patch
---

The platform build refuses a release whose source declares a model, an API document or a permission surface and whose revision does not carry `model.json`, `openapi.json` or `PERMISSIONS.md`, and one that declares a permission surface and pins no `@substrat-run/model-emit` with a `PERMISSIONS.md` renderer, naming the file and the fix (D-76). A new scaffold carries `model.json` and `PERMISSIONS.md`, and a studio project pins the scaffold's model-emit.
