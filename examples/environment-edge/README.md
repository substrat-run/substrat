# environment-edge fixture

A **test fixture**, not an example to copy. Two small apps that depend on each other, so a person can
prove on TEST that an edge between two apps is bound per environment (D-83, #3530 step 5): a named
environment's calls and events reach its pair, or a recording, and never an install.

Like `examples/environment-effects`, both install from npm and neither is a workspace member, so no
workspace gate reads them.

- [`ask`](ask) (`edge-ask`) calls `answer/give` directly (`POST /api/ask-now`) and through the queue
  (`POST /api/questions`), and imports `answer.given`. `GET /api/state` shows its own scope id, what
  became of each queued question, and each event received with the scope that answered.
- [`answer`](answer) (`edge-answer`) answers, naming **its own scope id**, and exports `answer.given`.
- [`recordings/edge-answer.json`](recordings/edge-answer.json) is a recording for an environment with
  no pair. It answers the text `recorded` and nothing else.

In each directory: `pnpm install`, `pnpm typecheck`, `pnpm run push`. Each has a `pnpm-workspace.yaml`, so a push packs that app and not this repo. Push and install `answer` first.
Then, in both apps, `substrat preview create --tag edge --ttl none` and `substrat environment add edge`.

## What each step proves

| Call from `edge` of edge-ask | Switch on TEST | Expected |
|---|---|---|
| Ask now | none | `answer.scope_id` is `edge`'s scope of edge-answer |
| Queue | `ENVIRONMENT_QUEUED_PEER_CALLS` | `done`, answered by the same scope; off: not delivered |
| Ask now, after `substrat environment pair edge edge-answer other` | `ENVIRONMENT_PAIRED_PEER_CALLS` | answered by `other`'s scope |
| Ask now with `recorded`, from an environment with no pair, after `substrat environment record` | `ENVIRONMENT_RECORDED_PEER_CALLS` | the recording; any other text is refused |
| State, after any answer | `ENVIRONMENT_BROKER_RELAY` in the router and the control plane, with the relay on for both apps | `received` holds the answer's id |

The last row needs `substrat environment effects edge own-connections` on edge-answer: an environment
runs a broker only when it was given connections of its own. It needs no connection stored.

In every row, `GET /api/answers` on edge-answer's **production** shows nothing new.
