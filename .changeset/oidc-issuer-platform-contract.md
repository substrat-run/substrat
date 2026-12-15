---
'@substrat-run/contracts': minor
'@substrat-run/cli': minor
---

An app offers or uses the platform's issuer contract, `@substrat/oidc-issuer@1`, in package.json as `substrat.offers` / `substrat.uses` (D-89). `substrat push` folds it into `provides` / `requires: ["oidc-issuer"]`, so nothing the platform runs changes, and warns when `oidc-issuer` is still written in `provides` or `requires`. A connector in `requires` stays there.
