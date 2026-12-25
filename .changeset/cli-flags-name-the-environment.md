---
"@substrat-run/cli": patch
---

`--cp=<url>` and `--tenant=<id>` are read like `--cp <url>` and `--tenant <id>`: the `=` spelling used to be ignored, so a command answered from the saved current environment instead of the one named. `--cp`, `--tenant` or `--token` with no value are refused, an option a command does not take is refused instead of ignored, and a command that changes something prints which control plane it acts on before it acts.
