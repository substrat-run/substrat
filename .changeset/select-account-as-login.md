---
'@substrat-run/demo-auth-server': patch
---

`prompt=select_account` (an app's "switch user") opens the sign-in screen even when someone is signed in, and returns to the app as whoever signs in, instead of ending on `unsupported_prompt_select_account`.
