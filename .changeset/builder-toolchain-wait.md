---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/builder": patch
"@substrat-run/control-plane": patch
---

The control plane answers `GET /source-builds/toolchain` — the CLI and contracts versions the hosted builder builds with — and advertises it as the `source-builder-toolchain` platform feature, so a deploy can wait for the builder its release ships (#3503).
