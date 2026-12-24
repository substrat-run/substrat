# Events

## Emitted milestones

All eight events have `schemaVersion: 1`. Import the `AssistantEvents` type from
`@substrat-run/engine-assistant` for an app's consumers.

| Event | Payload |
|---|---|
| `assistant.thread-created` | `threadId` |
| `assistant.turn-started` | `threadId` |
| `assistant.turn-finished` | `threadId`, `reason` (`done`, `awaiting-approval`, `stopped`, `budget`) |
| `assistant.approval-requested` | `threadId`, `callId`, `tool` |
| `assistant.approval-resolved` | `threadId`, `callId`, `tool`, `approved` |
| `assistant.thread-closed` | `threadId` |
| `assistant.thread-deleted` | `threadId` |
| `assistant.sender-erased` | `threadId`, `messages` (how many of one sender's messages went; never who) |

These are milestones, not the conversation stream. Text deltas and tool results live
in `assistant_events` and are read through `readEvents`; each delta does not produce
an outbox event.

## Personal data

Milestones contain no text, tool input or output, approval preview or digest, or owner
id in their payload. Each is `pseudonymous` with the thread owner's `subjectId` in
the envelope, so subject erasure redacts its payload as well as deleting the stored
conversation.

## Consumed events

None. The host drives the module [by call](./composing).
