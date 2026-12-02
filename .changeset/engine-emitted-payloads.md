---
'@substrat-run/engine-workorder': minor
'@substrat-run/engine-invoicing': minor
---

Each event the engine emits states its payload schema in `emittedPayloads`, so a composing vertical's generated `asyncapi.json` carries it as JSON Schema; emission and delivery are unchanged. The `@substrat-run/kernel` peer floor rises to 0.223.0.
