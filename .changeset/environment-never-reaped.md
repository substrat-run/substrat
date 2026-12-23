---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
'@substrat-run/cli': patch
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
---

A push never reaps or empties a named environment: `--refresh` on one is refused, and so is a push while an operator has it suspended or archived. Its data goes only with `substrat environment rm <name> --delete-data`. A tag named an environment while a push runs is judged again in the push's own writes: its reap claim and an expiry on an environment's preview are refused in the directory write, and naming a preview a push has claimed is refused.
