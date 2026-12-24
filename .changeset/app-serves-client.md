---
'@substrat-run/vertical-host': minor
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
---

#4395: an app that declares `substrat.client` serves the client its release holds at `GET /api/client.ts`, behind the sign-in `openapi.json` is behind, with an `ETag`. `docs.client` in `mountOperations`, `client` in `renderEntry`, and `substrat client --from <url> --out <file> [--check]` writes it without the app's source, reading the token from `SUBSTRAT_APP_TOKEN`.
