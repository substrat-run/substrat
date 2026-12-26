# Operations & permissions

## Registered operations

| Operation | Permission | Does |
|---|---|---|
| `assistant/create-thread` | `assistant:use` | Open a thread for the caller |
| `assistant/list-threads` | `assistant:use`; also `assistant:audit` for cross-owner reads | The caller's threads, most recently active first (another principal's, with audit) |
| `assistant/get-thread` | `assistant:use`; also `assistant:audit` for cross-owner reads | One thread |
| `assistant/read-events` | `assistant:use`; also `assistant:audit` for cross-owner reads | A thread's events after a cursor — how a client resumes |
| `assistant/send-message` | `assistant:use` | Say something in a thread, which begins a turn |
| `assistant/resolve-approval` | `assistant:use` | Approve or deny a gated tool call, bound to the input shown |
| `assistant/close-thread` | `assistant:use` | Close a thread; nothing more is appended |
| `assistant/delete-thread` | `assistant:delete` | Delete one of your own threads whole — every event, tool call and lease — as a retention purge does. Refused while the thread still has stored files |
| `assistant/authorize-file-upload` | `assistant:use` | Confirm the caller may attach a file to their own open thread, before a host stores it (owner only, even with `assistant:audit`) |
| `assistant/acquire-run` | `assistant:run` | Take the single-writer lease on a thread (host only) |
| `assistant/release-run` | `assistant:run` | Give the lease back when a run comes to rest (host only) |
| `assistant/append-events` | `assistant:run` | Append the assistant's events to a thread, fenced by the lease (host only) |
| `assistant/claim-execution` | `assistant:run` | Claim the one execution of an approved tool call (host only) |
| `assistant/claim-approved` | `assistant:run` | Claim an approved tool call with what its request stored (host only); the approved call's process makes this call |

Modules declare no HTTP paths. A composing app binds operations with
`defineEngineRoutes`. Registered handlers check the permissions above.

## In-scope functions

`createThread`, `listThreads`, `getThread`, `readEvents`, `sendMessage`,
`authorizeFileUpload`, `resolveApproval`, `closeThread`, `deleteThread`, `senderMessages`,
`unattributedMessages`, `eraseSenderMessages`, `acquireRun`, `releaseRun`, `appendEvents`,
`claimExecution` and `claimApproved` are exported for composition inside the caller's transaction.

The caller checks permissions before invoking them. In particular, `getThread` and
`readEvents` do not decide visibility: check `assistant:use` at the boundary and
call `assertThreadVisible`, which requires `assistant:audit` when the caller is not
the owner. For `listThreads`, check `assistant:audit` as well as `assistant:use`
before supplying another owner's subject. Own-thread reads require only `assistant:use`. `listThreads` returns an unpaged array; the registered
operation returns a page, ordered by most recent activity. `readEvents` returns
`{ events, lastSeq }` after the supplied sequence cursor.

## Permissions

- `assistant:use` opens threads and acts on the caller's own conversations.
- `assistant:audit`, together with `assistant:use`, widens reads to other owners.
  It never widens writes. An inaccessible thread returns `not_found`.
- `assistant:run` belongs to the host's system principal. The manifest declares
  `holder: 'system'`; a person's role cannot hold it. It drives leases, appends and claims.
- `assistant:delete` deletes one of the caller's own threads whole; somebody else's reads as
  absent. It is the only way
  anything leaves the record apart from an erasure of its owner or of a sender, and no event
  is ever removed alone. Give
  it to the principal that runs a retention purge, not to a person's everyday role. Purge a
  thread's files with `purgeAssistantThreadFiles` first: a thread that still has any is
  refused (`thread_has_files`).

## Who typed a message

`sendMessage` takes an optional `sender`, a data subject id, for an owner that writes one
record for several people (a team's). The `user-message` row carries it, and erasing that
subject deletes it; the `turn-start` above it and the rest of the thread stay. A message sent
without one is the owner's alone, and no row written before `sender` existed has one.

Erasure does not reach the files a sender's messages list: they belong to the thread. Before
shredding a sender, the host calls `purgeAssistantSenderFiles(storage, read, sender)` from
`/files`, with `read` bound to `HostAdmin.readSubject` for that sender. It removes every file
their messages attached, including one another message also refers to.

### Erasing a sender without the kernel's erasure

A host whose scope cannot run `HostAdmin.shredSubject` (one with no control plane) reaches the
same rows in place. These functions have no registered operation and check no key, so the
composing operation checks its own first:

- `senderMessages(ctx, { sender, after?, limit? })` lists the caller's own threads that hold a
  message of `sender`, paged by thread id. Each entry is `{ threadId, messages, files }`, where
  `files` counts the messages that list a stored file.
- `unattributedMessages(ctx)` counts the messages in the caller's own threads that carry no
  sender. Nobody can be named for them, and no erasure of a sender reaches them.
- `eraseSenderMessages(ctx, { threadId, sender })` deletes that sender's `user-message` rows in
  one of the caller's threads, which are exactly the rows an erasure of the sender deletes.
  The answers to them and every other row stay. Somebody else's thread erases nothing. It is
  refused (`sender_has_files`) while one of those messages lists a file, so remove the files
  first. It emits `assistant.sender-erased` `{ threadId, messages }`, which names neither the
  sender nor anything they wrote. A repeat erases nothing and emits nothing.
