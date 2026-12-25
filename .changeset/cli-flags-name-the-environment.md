---
"@substrat-run/cli": minor
---

`--cp=<url>` and `--tenant=<id>` are read like `--cp <url>` and `--tenant <id>`: the `=` spelling used to be ignored, so a command answered from the saved current environment instead of the one named. Behaviour that can break a script: `--cp`, `--tenant` or `--token` with no value is now refused (it used to fall back to the saved environment), and a command is refused, before it does anything, when it is given an option it does not take (`substrat model --cp …`, a misspelt `--tennant`, `--cp` on a command that never talks to a control plane). Every option a command reads today is still accepted, held by a test that scans the source. Commands that change something now print which control plane they act on before they act.
