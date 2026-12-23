---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
'@substrat-run/cli': patch
---

A push never reaps or empties a named environment: `--refresh` on one is refused, and so is a push while an operator has it suspended or archived. Its data goes only with `substrat environment rm <name> --delete-data`.
