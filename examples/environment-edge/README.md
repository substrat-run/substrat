# environment-edge fixture

A **test fixture**, not an example to copy. Two small apps that depend on each other, so a person can
prove on TEST that an edge between two apps is bound per environment (D-83, #3530 step 5): a named
environment's calls and events reach its pair, or a recording, and never an install.

Like `examples/environment-effects`, both install from npm and neither is a workspace member, so no
workspace gate reads them.

- [`ask`](ask) (`edge-ask`) uses edge-answer's contract, `@edge-answer/answers@1` (D-89), and names
  edge-answer only in its one dependency (`substrat.dependencies`, with the use). It calls `answer/peek`
  directly (`POST /api/ask-now`), a query that keeps nothing, and queues `answer/give`
  (`POST /api/questions`), the write: a write in another app is queued and a synchronous call reads
  (D-90). It takes the contract's `given` event through the use (`events.uses`). `GET /api/state` shows
  its own scope id, what became of each queued question, and each event received with the scope that answered.
- [`answer`](answer) (`edge-answer`) offers the contract and names no app: no `peers`. It answers,
  naming **its own scope id**, and exports `answer.given`, the contract's `given`.
  `answer/peek` names it too, and writes nothing. It is a declared query only on a release that reads `query: true`
  (#4508), which is why both apps depend on one: an edge-answer pushed before that answers the same call
  but the door cannot say it reads.
- [`recordings/edge-answer.json`](recordings/edge-answer.json) is a recording for an environment with
  no pair. It answers the text `recorded` and nothing else.

Neither keeps an old spelling (no `consumes[].from`, no `peers`). What admits each call, queued write and
event is the contract binding: edge-ask's install is bound to edge-answer's install at install, and a named
environment is bound as its app's install is, to its pair (the same name, or the environment a person
paired it with) and never to production (D-83 with D-89). An environment binds a contract only where its
install is bound for it.

In each directory: `pnpm install`, `pnpm typecheck`, `pnpm run push`. Each has a `pnpm-workspace.yaml`, so a push packs that app and not this repo. Push and install `answer` first,
then `ask`, whose install binds its use to edge-answer's install.
Then, in both apps, `substrat preview create --tag edge --ttl none` and `substrat environment add edge`,
in edge-ask first: an environment's binding is seated when its scope is (a define, a serve, a
`substrat scope provision`), so edge-answer's `edge` is seated once edge-ask's exists. Taken the other way
round, `substrat scope provision` on edge-answer's `edge` scope seats it.

## What each step proves

| Call from `edge` of edge-ask | Switch on TEST | Expected |
|---|---|---|
| Ask now | none | `answer.scope_id` is `edge`'s scope of edge-answer |
| Queue | `ENVIRONMENT_QUEUED_PEER_CALLS` (on unless `off`) | `done`, answered by the same scope; `off`: not delivered |
| Ask now, after `substrat environment pair edge edge-answer other` and a `substrat scope provision` of `other`'s scope, which seats its binding | `ENVIRONMENT_PAIRED_PEER_CALLS` | answered by `other`'s scope |
| Ask now with `recorded`, from an environment with no pair, after `substrat environment record` | `ENVIRONMENT_RECORDED_PEER_CALLS` | the recording; any other text is refused |
| State, after a queued question is answered | `ENVIRONMENT_BROKER_RELAY` in the router and the control plane, with the relay on for both apps | `received` holds the answer's id, taken as the contract's `given` from `edge`'s pair |

The last row needs `substrat environment effects edge own-connections` on edge-answer: an environment
runs a broker only when it was given connections of its own. It needs no connection stored.

`busy-until 2027-01-01T12:00:00.000Z` is answered with a 500 until that instant and then as any text, so a write the
platform has to retry can be followed from its first attempt to its answer.

Two texts end a queued write differently, so the other two outcomes of D-90 can be read: queue `refuse` and
edge-answer refuses it (`conflict`, `fixture_refusal`), so the question's answer reads `refused` and edge-answer
writes nothing; queue `rollback` and edge-ask fails after it has queued, so the transaction rolls back and
`GET /api/state` shows no question for it. The question and the intent are written in the same transaction, so one rollback
removes both; `GET /api/state` reads intents only to attach answers to questions, so it proves the question's absence, and
that nothing reaches edge-answer is read on edge-answer's `GET /api/answers`.

In every row, `GET /api/answers` on edge-answer's **production** shows nothing new. The rows that ask
now write nothing anywhere: the scope id they answer with is the proof of where the call went.
