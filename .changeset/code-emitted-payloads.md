---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/dashboard': patch
---

A module states the payload of an event it emits from code in `ModuleRegistration.emittedPayloads` (a Zod schema per type and version), and its generated `asyncapi.json` carries it, converted by the new `eventPayloadJsonSchemaOf` — the conversion an operation's `emits` goes through. The kernel exports `memberRemoveRequestedPayload`, which the dashboard states for `member.remove-requested`.
