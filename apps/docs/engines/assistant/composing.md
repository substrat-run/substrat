---
description: "Register the assistant engine, drive its single-writer run loop, and resume turns after approval decisions while handling tool execution recovery."
---

# Composing & extending


<CommunicationFlow kind="assistant" />

The engine never calls a model. A host runs the loop and writes the result through the engine:

1. A person says something: `sendMessage` appends their message and begins a turn.
2. The host takes the lease with `acquireRun`, then calls the model and its tools.
3. The host appends what happened with `appendEvents`: text, tool calls, sources.
4. A tool that changes something is proposed with an `approval-request`. Its digest binds the
   person who may approve, the thread, the call, the operation, the input, the deployed version,
   an expiry and a one-time value. The turn rests there.
5. The person approves or denies with `resolveApproval`, passing the digest they were shown.
   An approval after the expiry, or under a newer deploy, is refused; a denial always works.
6. An approval starts the `assistant-tool-call` process as the person who approved. It holds
   the entity the call's operation addresses for up to 15 minutes, so nobody else writes it first.
   The host registers `assistantToolCallJob` once, and that process claims the call, runs the
   operation as the approver, checked again for them then, and records `tool-output` or
   `tool-error`. While the hold stands, the host's own path (take the lease, `claimExecution`,
   run the operation) is refused with `conflict`/`entity_held` when the operation writes that entity.


## Registering the engine

The package is public on npm; add it to the vertical like any other engine dependency.

```ts
import { APPROVED_CALL_JOB, assistantManifest, assistantModule } from '@substrat-run/engine-assistant';
import { assistantToolCallJob } from '@substrat-run/engine-assistant/process';

host.registerModule(assistantModule);
// Runs approved calls. `version` is the deployed version requests are made under.
host.registerJob(assistantManifest.id, APPROVED_CALL_JOB, assistantToolCallJob({ version }));
```

A host that registers no handler for `assistant-tool-call` runs no approved call: the run fails
at the next pass, unrun, and frees its hold.

Call the [in-scope functions](./surface) inside the host's transactions, with the
caller permissions checked at the boundary. The stream vocabulary and `approvalDigest`
come from `@substrat-run/contracts/assistant-stream`.

## Resuming after an answer

An approval or denial resumes the turn. After either answer, the host must take the
lease and write `turn-finish` or `turn-error`; until then, new owner messages fail with
`turn_in_progress`. A later run can take over a stale lease and close an abandoned
turn. Without a run, the owner's way out is to close the thread.

The process records the call's outcome and does not finish the turn: the host's next run
does, once the outcome is on the record. The claim cannot be atomic with the operation's
effect, so the process keys each of its moves to its run, and a replay is answered from what
was recorded. The target operation checks its own permissions as the approver. An approval
grants no target authority.
