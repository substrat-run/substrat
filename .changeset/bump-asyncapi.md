---
'@substrat-run/model-view': minor
'@substrat-run/cli': minor
---

The computed bump reads `asyncapi.json` too (K-74): an event sent or received added is minor, removed or replaced is major, a sent event's ordering key, time to live or repeat-safety changed is major, and a subscription's own delivery policy is patch.
`substrat changeset` and `--check` read it beside `model.json`, `openapi.json` and `PERMISSIONS.md`; a host ranking a listed promote, which holds no `asyncapi.json`, is unchanged.
