---
'@substrat-run/contracts': minor
'@substrat-run/dashboard': patch
---

An installed app with no sign-in configured no longer looks healthy (#3462). Contracts adds `signInSetupOf`, which judges from an install's configuration whether it can sign anyone in, the way `@substrat-run/vertical-auth` selects its provider: a delivered `substrat:auth` issuer, or `AUTH_PROVIDER=oidc` with an `OIDC_ISSUER`. It applies to a vertical that declares `AUTH_PROVIDER`; a secret setting counts by presence, through `SECRET_SETTING_PRESENT`. The dashboard uses it to show such an app as **Needs setup**, with the remedy, in the Apps table, on the app's page and on its Settings → Identity card. The install form warns before an app is created without an issuer.
