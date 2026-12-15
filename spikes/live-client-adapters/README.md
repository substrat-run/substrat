# One core, two cache libraries (the spike)

Evidence for [#4361](https://github.com/substrat-run/substrat/issues/4361) and
[rfc/live-client.md](../../docs/rfc/live-client.md) §6. It asks one question: can a client core that keeps no
data carry both TanStack Query and TanStack DB, or does its surface quietly assume one of them?

Only the findings are kept here (D-82). The experiment ran from commit
`441ac573571e280045259a4906c9cf22bec8f162`, on the branch `ao/substrat-795/live-client-adapters-code`.

**The short answer.** It can. Both adapters run on the same core, unchanged. Per read the core offers three
things: `key`, `read(have)` and `onStale(fn)`.

## Method

Node, with a small server in memory in place of a scope: one list, sharing, and a batched read that answers
`same` for a token it has seen. The socket is a function call. `@tanstack/query-core` 5.108,
`@tanstack/db` 1.0.0-rc.1.8. Sizes are esbuild bundles, minified, then gzip. The run passed three times of three.

## What held

| Case | Query | DB |
|---|---|---|
| Two reads opened together are one request | yes | yes |
| Another person's write shows after a signal, as one request | yes | yes |
| An optimistic row is confirmed, and no frame shows it twice or not at all | yes | yes, with a key the client makes |
| A refused write leaves nothing behind | yes | yes |
| Access withdrawn drops the data; access given brings it back | yes | yes, with the status kept beside the collection |

| Bundle | Size |
|---|---|
| The core | 0.5 kB |
| Core and Query adapter | 9.6 kB |
| Core and DB adapter | 74.6 kB |

## What it taught

- **The optimistic row has to go in the same step as the answer that confirms it.** Dropping it when the write
  returns gives a frame with neither. Dropping it after the new answer is shown gives a frame with both. The rule
  that works: mark it when the write is saved, and drop it with the first read *started* after that. No event id or
  version is needed for it.
- **Query edits its cache and restores a copy on failure.** With two writes in flight that undoes the wrong one. The
  adapter keeps the server's answer apart and lays pending writes on top.
- **DB takes an answer as the whole set.** Its Query collection deletes local rows that are missing from it, and its
  documentation says so. An adapter must refuse an answer that has more pages.
- **DB has no place for "you may not read this any more".** An empty collection looks the same as an empty list.

## What was not tested

A real socket, a real scope, a browser, two tabs, paging, or any framework's bindings. The core in the spike has no
reconnect and no polling, so its 0.5 kB is a floor and not an estimate.
