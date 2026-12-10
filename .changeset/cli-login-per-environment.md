---
"@substrat-run/cli": minor
---

One login per control plane: `substrat login --cp <url>` adds or replaces only that environment's login, and the others stay, so you can be signed in to more than one at once. Every command uses the login and default workspace of the control plane it resolves to, and never sends one environment's credential to another. `substrat login --list` shows the stored environments (no tokens), `substrat login --use <url>` picks the one used without `--cp`, and `substrat logout [--cp <url>]` removes one. An existing `~/.substrat/config.json` is read as one environment and kept.
