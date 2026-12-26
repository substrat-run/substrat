# @substrat-run/app-client

Pages that stay current. A page names the declared reads it shows; this library asks for them
together, keeps them fresh, and shows a write before the server has answered.

```ts
// api.ts, once: everything a page imports
import { createClient } from './api.generated.js'; // written by `substrat client` from the model

export { reads } from './api.generated.js';
export { act, live } from '@substrat-run/app-client/lit'; // or `act, useLive` from `/react`
export const api = createClient();
```

```ts
// main.ts, once
import { connect, start } from '@substrat-run/app-client';
import { queryStore } from '@substrat-run/app-client/query';
import { api } from './api.js';

start(queryStore(connect(api)));
```

```ts
// a Lit element
import { act, api, live, reads } from './api.js';

items = live(this, () => reads.listItems({ listId: this.listId }));
// this.items.status, this.items.data, this.items.hasMore, this.items.more()
```

```tsx
// a React component
import { act, api, reads, useLive } from './api.js';

const items = useLive(reads.listItems({ listId }));
```

```ts
// a write, shown at once
await act(() => api.addItem({ listId, text }), {
  show: [[reads.listItems({ listId }), (rows) => [...rows, draft]]],
});
```

Types come from the model all the way: `items.data` is the read's own row type.

## What a page shows

| `status` | `data` | Means |
|---|---|---|
| `idle` | none | The page gave no read, because nothing is picked yet, say |
| `loading` | none | Asked for, not answered |
| `ready` | yes | `refreshing` while a new answer is on its way. `error` when the latest refresh failed, and `data` is then what the page had |
| `refused` | none | The app said no: signed out, no access, gone. What the page had is dropped, and shown again if access is given back |
| `failed` | none | No answer has ever come. It is asked for again by itself |

## When a read is asked for again

After every `act`, whichever way it ended. When the tab is looked at again, or the network is back.
Every minute while the tab is visible. A hidden tab is quiet. An answer that did not change comes
back as "the same", so most of these requests are small.

**A write outside `act` refreshes nothing** until the next of those moments.

## Layers

- `.` is the core, with no dependency: one request for everything asked in the same tick, and when to
  ask again. It keeps no data.
- `/query` is the store, on `@tanstack/query-core`.
- `/lit` and `/react` are `live`, `useLive` and `act`.

Each dependency is an optional peer: an app installs those it uses. Together they are 12 kB
compressed for a Lit app, beside Lit itself.

An app that does not serve `POST /api/reads` still works. Each read is then made by its own route.

The reference is [substrat.net/reference/app-client](https://substrat.net/reference/app-client), and the design
is [the RFC](https://github.com/substrat-run/substrat/blob/main/docs/rfc/live-client.md).

## Uploading a large file to the customer's storage

`@substrat-run/app-client/source-upload` slices a `File` with `Blob.slice`, sends the parts straight to
the customer's storage a few at a time, retries a part on a fresh link, and resumes after a reload. It has
no dependency and holds no credential: the app supplies its five steps (its own operations and routes,
each minting the proof for the signed-in person).

```ts
import { uploadSourceFile } from '@substrat-run/app-client/source-upload';

const result = await uploadSourceFile(file, steps, {
  signal: cancel.signal, // abort the upload and its session
  onProgress: ({ loaded, total }) => draw(loaded / total),
  onSession: (session) => localStorage.setItem('upload', JSON.stringify(session)), // to resume after a reload
});
```

See [Files at the source](https://substrat.net/concepts/files-at-source) for the steps, the storage's CORS
rule and which refusals are retried.
