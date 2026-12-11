# @substrat-run/app-client

Pages that stay current. A page names the declared reads it shows. The library asks for them
together, asks again when something may have changed, and shows a write before the server has
answered.

```sh
npm install @substrat-run/app-client @tanstack/query-core
```

It works on the client that [`substrat client`](/reference/cli) writes from the app's model, and
has a part for [Lit](https://lit.dev) and one for React. Your pages hold no request code and no
timers.

The package is still `0.x`: a minor release may change its names.

## Start it once

```ts
import { connect, start } from '@substrat-run/app-client';
import { queryStore } from '@substrat-run/app-client/query';
import { createClient } from './api.generated.js';

const api = createClient();
start(queryStore(connect(api)));
```

## Show a read

`reads` is in the generated client. Each of its functions names a read and its input, and sends
nothing by itself.

```ts
// a Lit element
import { live } from '@substrat-run/app-client/lit';
import { reads } from './api.generated.js';

items = live(this, () => reads.listItems({ listId: this.listId }));
```

```tsx
// a React component
import { useLive } from '@substrat-run/app-client/react';

const items = useLive(reads.listItems({ listId }));
```

Return or pass `undefined` while there is nothing to show, because no list is picked yet, say.

| `status` | `data` | Means |
|---|---|---|
| `idle` | none | The page gave no read |
| `loading` | none | Asked for, not answered |
| `ready` | yes | `refreshing` is true while a new answer is on its way. `error` is set when the latest refresh failed, and `data` is then what the page had |
| `refused` | none | The app said no: signed out, no access, or gone. What the page had is dropped, and shown again if access is given back |
| `failed` | none | No answer has ever come. It is asked for again by itself |

A paged read also has `hasMore`, `more()`, which shows one page of rows more, and `total` when the
read declares one.

## Write

```ts
import { act } from '@substrat-run/app-client/react'; // or /lit

await act(() => api.addItem({ listId, text }), {
  show: [[reads.listItems({ listId }), (rows) => [...rows, draft]]],
});
```

`show` says what each read looks like while the write is on its way. It is optional. The server's
answer takes its place, and a refused write takes it away. `act` rejects with the client's own
error, so the page can say why.

Everything on the page is asked for again when the write has ended. **A write made outside `act`
refreshes nothing** until one of the moments below.

## When a read is asked for again

- After every `act`, whichever way it ended.
- When the tab is looked at again, or the network is back.
- Every minute while the tab is visible. `connect(api, { pollEveryMs })` changes that. A hidden
  tab asks for nothing.

So a change that somebody else made is seen within a minute. An answer that did not change is
not sent again, so most of these requests are small.

## What the app serves

Reads that are asked for together go in one `POST /api/reads`, and are answered from one moment, each
under its own permission. An app on its [generated entry](/reference/cli#entry) serves it. An app
with an entry of its own turns it on with the `reads: true` option of
[`mountOperations`](/reference/vertical-host#mountoperations-app-operations-resolvestub-options).

An app that does not serve it still works: each read is then made by its own route.

## Parts

| Import | What | Needs |
|---|---|---|
| `@substrat-run/app-client` | One request for what is asked for together, and when to ask again. It keeps no data | nothing |
| `/query` | Holds the answers and the pending writes | `@tanstack/query-core` |
| `/lit` | `live`, `act` | `lit` |
| `/react` | `useLive`, `act` | `react` |

Each dependency is an optional peer, so an app installs those it uses. `start` takes any `Store`, so
another cache can take the place of `/query` without a change in a page.
