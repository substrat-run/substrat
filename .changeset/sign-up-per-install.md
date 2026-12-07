---
'@substrat-run/vertical-host': minor
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
---

Each install can close an app's open sign-up for itself (#3378). `substrat.entry.signUp.setting` names a setting the provision module's `envSpec` declares, and not a secret. The door reads that install's resolved value and lets a newcomer in only when it is `open` or has no value. `closed`, or any other value, keeps them out, so a mistyped value never opens sign-up. With no `setting`, sign-up is open on every install, as before. `workerDoor`'s `signUp` takes `setting`. `renderEntry` renders it. `substrat entry` refuses a setting the `envSpec` does not declare, or declares secret, and refuses a pinned model-emit that does not render the setting.
