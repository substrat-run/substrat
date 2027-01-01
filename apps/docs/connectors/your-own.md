# Your own connector

When the provider your app needs is not in the [list](/connectors/#available-connectors), your
app can define the connector itself and ship it with `substrat push`. Nothing has to change on the
platform. The platform still keeps the credential, the bindings, the connector's state and the
sweep schedule. It runs your provider code **in your app's own worker**, and hands it one
connection at a time.

::: tip Decision
This rests on [D-64](https://github.com/substrat-run/substrat/blob/main/docs/decisions/D-064-a-vertical-may-define-its-own-connector-and-it-runs-in-the-vertical-s-worker.md),
ratified on 2026-11-23. Listing your connector for other apps is not built yet. The design is
[app-connectors.md](https://github.com/substrat-run/substrat/blob/main/docs/architecture/vertical-connectors.md).
:::

## At a glance

| | |
|---|---|
| **Name** | `<namespace>.<name>`, e.g. `acme.docbox`. The dot is what marks it as yours; a platform connector's name never has one |
| **Where it runs** | your worker, called by the platform through the router |
| **What it can reach** | on each call, the hosts your app declares in `substrat.outbound` |
| **What it can write** | what its connection is granted, through your app's own operations |
| **Credential** | entered by the tenant into the form your declaration describes; stored sealed by the platform, and handed to your connector's code on each call |
| **Not yet** | OAuth consent rounds, webhooks, sending mail, listing it for other apps |

## Defining it

Put the connector in its own entry module. It is host code, not module code, so it may call
`fetch` — through the context it is handed — and it must not be imported by your modules.

The [boundary linter](/reference/boundary-lint), which `substrat push` runs, holds the file to that.
In the module `substrat.connectors` names, `ctx.fetch(…)` is admitted, and so is a `fetch` received
as a parameter. The global `fetch` is refused, also when it is only passed to a helper. The
exemption is for that one file: a helper that calls `fetch` belongs in it, since every other file in
`src/` is read as module code.

```ts
// src/connectors.ts
import { defineConnectors } from '@substrat-run/vertical-host/connectors';
import { ConnectorRefusal } from '@substrat-run/kernel';

export const connectors = defineConnectors({
  'acme.docbox': {
    label: 'DocBox',
    description: 'The document box an accounting firm shares with its client.',
    fields: [
      { key: 'company', label: 'Company code', secret: false },
      { key: 'user', label: 'User', secret: false },
      { key: 'password', label: 'Password', secret: true, sentTo: { hosts: ['api.docbox.example'] } },
    ],
    grants: [],                          // standing grants the connection holds
    async probeCandidate(secret, { fetch }) {
      const ok = await signIn(fetch, secret);
      return ok ? { ok: true, accountLabel: secret.company } : { ok: false, refused: true, error: 'sign-in refused' };
    },
    async probe(ctx) {
      return (await signIn(ctx.fetch, ctx.secret)) ? { ok: true } : { ok: false, refused: true };
    },
    async sweep(ctx) {
      const since = (await ctx.state.get('cursor')) as string | undefined;
      const docs = await listNewerThan(ctx.fetch, ctx.secret, since);
      // Land each by the provider's own id: if a later landing fails, the cursor below is not saved,
      // and the next sweep lands these again — so the operation must treat a repeat as a no-op.
      for (const doc of docs) await ctx.land({ providerId: doc.id, ...doc });
      if (docs.length) await ctx.state.put('cursor', docs.at(-1)!.modifiedAt);
      return { landed: docs.length };
    },
  },
});
```

Name the module in `package.json`. An app with a [generated worker entry](/reference/cli#entry) also
sets `connectors` in its `entry` block, beside the fields already there, and runs `substrat entry`:

```json
{
  "substrat": {
    "connectors": "src/connectors.ts",
    "outbound": ["api.docbox.example"],
    "entry": { "connectors": true }
  }
}
```

The generated entry then mounts the module and routes the events its connectors declare. An app that
writes its worker entry by hand mounts the same value itself:

```ts
// src/worker.ts
import { connectors } from './connectors.js';

mountPlatformSurface(app, { /* … */ connectors });
```

Either way, `substrat serve` does not call your connector: run it locally from a node dev server, as
below.

`probe` and `probeCandidate` are required, as they are for every connector: a connection a tenant
cannot test is a button that fails. A probe may answer `{ ok: true }` alone.

`fields` is the form the tenant fills in to connect. A field marked `optional: true` may be left
empty, and is then left out of `ctx.secret`. The form adds " (optional)" after its label for you, so
write the label without it: `{ key: 'name', label: 'Name', secret: false, optional: true }`. A
connector that needs no credential marks every field optional; it is connected with them all empty,
and its `ctx.secret` is `{}`.

## Saying where a secret may go

Every field marked `secret: true` names the hosts its value may be sent to, in `sentTo`. A push
refuses a secret field without one, and a host that `substrat.outbound` does not declare. You may
narrow it further, to methods and path prefixes, when the secret is only ever sent to one endpoint:

```ts
{ key: 'clientSecret', label: 'Client secret', secret: true,
  sentTo: { hosts: ['auth.docbox.example'], methods: ['POST'], paths: ['/oauth/token'] } },
```

A value that is never sent, such as a key that signs something locally, says `sentTo: { hosts: [] }`.

A secret field can instead be added to your requests by the platform, so your app never sees its
value: `injectAs: { as: 'bearer' }` for an `Authorization: Bearer` header, or
`injectAs: { as: 'header', name: 'x-api-key' }` for the value alone in one header. A secret that is sent
behind a login, as `<login>:<secret>`, names the field the login is typed in:

```ts
{ key: 'user', label: 'User', secret: false },
{ key: 'password', label: 'Password', secret: true, sentTo: { hosts: ['api.docbox.example'] },
  injectAs: { as: 'pair', name: 'authorization', login: 'user', encoding: 'basic' } },
```

`encoding: 'basic'` sends HTTP Basic (`Basic ` and the pair in base64), and `'plain'` sends the pair as it
is. The login is a field that is not secret, and a login with a colon in it is refused.

A sign-in that takes the password in its JSON body names the one member it goes in:

```ts
{ key: 'password', label: 'Password', secret: true,
  sentTo: { hosts: ['*.docbox.example'], methods: ['POST'], paths: ['/v1/signin'] },
  injectAs: { as: 'json', member: ['password'], encodings: ['plain', 'base64'] } },
```

Your request names the field in the header below, and its body holds `credentialBodyMarker('plain')` (or
`'base64'`) from `@substrat-run/contracts` at that member. The platform puts the password there and leaves
every other byte as you wrote it. The body is `application/json`, not compressed, and at most 64 KiB. The
answer comes back to you, unless it repeats the password or is over 1 MiB: then you get a `403` that says
the request was sent. The marker stands in the body once, or nothing is sent. A
password shorter than 8 characters is looked for only where no letter or digit touches it. A withheld answer
tells you that the provider repeated the password, so it can also confirm a guess your own code put in
another member. The session token the answer carries is yours to keep and to send, so your app still
holds that.

Keep that session sealed, never as readable text. Declare `sessionKey: true` on the connector, and every call but
`probeCandidate` hands you `ctx.sessionKey`: 32 random bytes in base64url that the platform makes and
keeps for this connection alone. Encrypt the session with it (AES-GCM from Web Crypto, with a new IV each
time) before you store it, in `ctx.state` or in your app. The key is the same in every call, in every scope
of the connection, so name the scope in what you encrypt if each has a session of its own. When a person
replaces the credential the key becomes another one: what you sealed before does not open, and you sign in
again. Never log or store the key itself. A control plane older than this option refuses the push, and a
connector the platform connects by OAuth cannot declare it.

A field with `injectAs` is missing from `ctx.secret`, and from what `probeCandidate` is handed, in every call. Your code names it in
the request header `x-substrat-credential` instead, and the value goes only where the field's `sentTo`
admits. While `probeCandidate` runs, leave `account` out of that reference: the trial is what finds it
out. Nothing is stored before the trial passes. A push refuses `injectAs` on a field that is not secret,
or on one sent nowhere.

To move a connector you already have, keep the field keys as they are. The connections your customers made
keep working, and nobody types anything in again.

The header's value is JSON: the connector, the field and, for a connector with one connection per
account, the account. `credentialRefHeader` from `@substrat-run/contracts` writes it and refuses one
that does not parse:

```ts
import { credentialRefHeader } from '@substrat-run/contracts';

await ctx.fetch('https://api.docbox.example/v1/documents', {
  headers: {
    'x-substrat-credential': credentialRefHeader({ provider: 'acme.docbox', field: 'token' }),
  },
});
```

The platform takes the reference off, adds the credential in place of any header of that name you set
yourself, and sends the request without following a redirect.

## Reaching a server only your customer can name

Some customers run the server themselves, such as their own file storage, so you cannot list its host in
`substrat.outbound`. Say `reaches: true` on the field that holds its address:

```ts
{ key: 'endpoint', label: 'Address', secret: false, reaches: true, placeholder: 'https://files.example.com' },
{ key: 'secretKey', label: 'Secret key', secret: true, sentTo: { hosts: [] } },
```

A call for that connection may then reach that one host, beside the hosts your version declares. No other
connection and no other request your app makes gets it. A local run with `devConnectorPlatform` does
the same. On the hosted platform this is on in production and off in the platform's test environment.

- **One field, required and not secret.** A push refuses anything else.
- **The address is `https://`, on port 443, with a public name.** An IP address, a private name and the
  platform's own hosts are refused, also in a local run.
- **A person types it in**, on the dashboard or on the form a `connect-credential` request opens. Your own
  server may not send a connection for such a connector: `/internal/connections/upsert` answers `403`.
- **Changing it means typing everything in again.** Nothing of the old credential is kept.
- **A connection made before you added `reaches`** works as it did, and reaches the address only after a
  person has typed it in again.
- **20 new addresses an hour** for one team, all its apps together.
- **Your secret is not sent there.** `sentTo` names hosts you declare, so this fits a connector that signs
  its requests with the key, as S3 storage does, and not one that sends the key itself.

Adding `reaches` is a change of permissions, so a promote stops until a person has approved it.

A field without `injectAs` is handed to your code as before. That is the right choice for a value you
sign with, put in a URL or a body, or trade for a token, and the install review then says that your app
sees this credential. One connector can have both kinds of field.

`injectedConnector({ … })` from `@substrat-run/vertical-host/connectors` is for a connector that holds
no credential at all: its hooks are typed without `ctx.secret`, and a push refuses a secret field
without `injectAs`. If your hooks read a field that is not secret, such as a region, use the ordinary
form, where `ctx.secret` still carries it.

`ctx.fetch` holds you to it. A request that carries a secret's value, in a header (a `Basic` pair
included), the URL or the body, to a host, method or path its field does not name, is refused before
it is sent: the call throws a refusal and the attempt shows on the connection's health. Redirects
are followed one hop at a time while a secret rides, and a hop to another host is judged again. A
request that carries no secret is sent as before. This is a guard against a mistake, not a wall:
code that holds the value can still send it some other way.

## Declaring where it lands

A sweep writes by invoking one operation your module declares, holding one key — the same
declaration a platform connector uses:

```ts
connections: [{ provider: 'acme.docbox', operation: 'docs/land', permission: 'docs:land' }]
```

After a tenant connects, the platform's next connector pass grants that key to the connection on
each of the app's scopes and binds it there. Every sweep is then **one call per bound scope**, sent to the
deployment that scope runs, and `ctx.land(input)` invokes `docs/land` there as the connection.

An app that is archived, or otherwise not active, is left out: no call is made for it, and its binding,
credential and cursor stay. It is swept again on the first pass after it is active. A connection with no
active app is not polled at all, and says so once on its row.

## Routing events to it

To act on something your app emits — a document a user asked to file with the provider — route the
event type to `dispatch`:

```ts
'acme.docbox': {
  // …
  events: ['docs.files-requested'],
  async dispatch(ctx, event) { /* upload, then ctx.state.put(...) to remember it */ },
}
```

A generated entry with `connectors` registers it on your scope host. In an entry you write by hand,
register it yourself:

```ts
declareConnectorEvents(host, connectors);   // beside host.registerModule(...)
```

The event becomes a platform request; the platform opens the connection and calls `dispatch` with
it. Delivery is **at least once**, so key what you do on the event id.

Which connection the event goes through is decided by the scope that emitted it:

- **The one the event names**, when its payload carries a top-level `connectionId`. Only a
  connection bound to that scope can be named: its own, or the tenant's bound there. Naming any
  other (unknown, revoked, unbound, another scope's) settles the event failed, in the same words for
  each.
- **Its own connection bound to it**, when there is exactly one. An own connection the scope has
  unbound (after changing account, say) is never chosen.
- **The tenant's connection** otherwise. With no live one, or with two, the event is retried until
  the attempt ceiling.

A scope with several of its own bound whose event names none is sent through the tenant's
connection, as it always was, and the platform logs a warning naming the app and how many are
bound. An app that binds several accounts of one provider should put the `connectionId` in every
event it routes.

## What the context gives you

::: info Target architecture
This page describes what runs today. `ctx.secret` hands your connector the credential itself, and
`ctx.fetch` refuses it on its way to a host its field does not name. The platform is to add the
credential to the request outside your code, so a connector can use a credential and never read one.
[What is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#8-egress-credentials-and-connectors).
:::

| | |
|---|---|
| `ctx.secret` | the fields the tenant entered, for this connection |
| `ctx.sessionKey` | with `sessionKey: true`: this connection's key, for sealing a session your code keeps |
| `ctx.fetch` | bounded by a deadline, every call recorded on the connection's health, and a secret refused anywhere its field's `sentTo` does not name |
| `ctx.state` | `get` / `put` / `list`, kept by the platform between calls; `put(key, null)` deletes |
| `ctx.scope` | on a sweep, bind or dispatch: the scope, and the binding's operation and options |
| `ctx.land(input)` / `ctx.invoke(op, input)` | run an operation in that scope as the connection; its grants decide |
| `ctx.attachments` | `upload` and `open`, as the connection |

State comes in with each call and goes back with the answer. It is written **only when the call
succeeds**, so a cursor never moves past work that did not land. It is capped at 512 KiB and 2,000
keys, on each call's writes and on the total kept, and a key is at most 1,024 bytes in UTF-8, what an
object key may have, so a provider's path can be the key. A call that would cross a cap writes no
state and fails, so delete keys you no longer need. A sweep per app lands as it runs, before the
platform sees its state: what it landed stays, its cursor did not move, and the next sweep lands the
same inputs again, so land through an operation that takes an input twice without harm. A
whole-connection sweep lands nothing from an answer whose state would cross a cap. A document box of
a few hundred items fits; a whole drive does not.

Your app's own version reads the state it is sent with the packages it was built with. Once a key over
200 characters is kept, a version built with packages from before the 1,024-byte limit refuses every
call of that connection, so do not go back to such a version while keys that long are kept.

The team sees which cap stopped the connection as its last error on the Integrations page: the
longest name, the number of entries or the size, against its cap, and whether it is the connection's
state or one app's. Nothing in it comes from a key. To find which of your keys grew, count them in
your connector: group the keys a test sweep leaves by what comes before their first `:`, and the
largest group is the one to trim.

Before that, from 80 percent of either cap, the connection shows **Connector state nearly full** on the
Integrations page, with how full it is and of which cap, and whether it is the connection's state or one
app's. It goes away once a call leaves the state under 80 percent.

Two limits to design around. The writes of a successful call are applied one key at a time, so a
platform fault partway through can leave some applied while the call is reported failed and run
again — never rely on two keys changing together. And a sweep and a dispatch on the same scope each
work from their own copy, so a key both of them write is last-writer-wins: give each its own keys.

Throw `ConnectorRefusal` for a failure retrying cannot fix (a revoked password): a dispatch then
fails for good and a probe answers `refused`. Any other throw is retried.

### How often it is swept

The platform sweeps a connection about every quarter of an hour. A provider that changes once a day
does not need that. Say so with `sweepEveryMinutes`, a whole number from 15 to 1440 (a day):

```ts
'acme.docbox': {
  // …
  sweepEveryMinutes: 240,
  sweep,
}
```

The interval starts at a sweep that went well. A sweep that failed is tried again as if there were no
interval, and so is one that returned `more: true`. The next sweep does not wait for the interval when a
binding, a credential or a grant is new, or when a new version of your app is installed. A sync somebody asks
for, **Test connection** and webhooks never wait for it. A push refuses a number outside the range, and an
interval on a connector without a `sweep`.

### When only a person can fix it

Some failures end only when somebody does something at the provider. Throw `ConnectorWaitsForPerson`
from `sweep` or `sweepConnection` for those, with one of three codes:

| Code | Throw it when |
|---|---|
| `sign-in-ended` | the provider takes a new sign-in before it answers again, a second factor included |
| `approval-needed` | somebody has to approve the access at the provider |
| `account-action` | something has to be done on the account: terms to accept, a plan, a lock |

```ts
import { ConnectorWaitsForPerson } from '@substrat-run/kernel';

async sweep(ctx) {
  const items = await ctx.fetch('https://api.docbox.example/items');
  if (items.status === 401) throw new ConnectorWaitsForPerson('sign-in-ended');
  // …
}
```

The Integrations page then shows **Waits for a person** on the connection, with what to do and since
when. From the second such answer in a row the platform sweeps the connection once a day instead of
at its usual interval. The sweep goes back to its interval as soon as a new credential is stored,
**Test connection** works, a sync works, or the daily sweep does. The code is all that is kept, so
put nothing of the provider's answer in it.

**Do not return normally from a sweep that waits for a person.** A sweep that returns says that the
connection works: the page shows it as connected, and nobody is told that something is needed. Throw
the same code on every sweep for as long as it lasts.

## Running it locally

A local dev server has no control plane and no router, so a connector would otherwise run only in
your tests. Two pieces give it the hosted path on your laptop. `localConnectorCalls` calls your
connector through the same routes a deployment serves, with its `fetch` held to the hosts you
declare. `devConnectorPlatform` is the control plane's own code for a connector you define. Here it
runs over your dev server's SQLite host, so it keeps the credential, the bindings and the state there:

```ts
// src/server.ts: the dev entrypoint, never the worker
import { devConnectorNetwork } from '@substrat-run/adapter-sqlite';
import { devConnectorModeOf, devOutboundOf, DEV_CONNECTORS_ENV, DEV_OUTBOUND_ENV } from '@substrat-run/contracts';
import { devConnectorPlatform } from '@substrat-run/control-plane-api';
import { connectorDoorOf, localConnectorCalls } from '@substrat-run/vertical-host/connectors';
import { connectors } from './connectors.js';

// The provider, the provider recorded, or the recording: `substrat dev --connectors <mode>`.
const network = devConnectorNetwork({ dataDir, mode: devConnectorModeOf(process.env[DEV_CONNECTORS_ENV]) });

const platform = devConnectorPlatform({
  host,                       // the dev server's SqliteScopeHost
  actor: staffActor,          // the local platform actor
  vertical: 'acme-docs',      // the slug your seed provisions scopes as
  declarations: connectors.declarations(),
  outbound: devOutboundOf(process.env[DEV_OUTBOUND_ENV]) ?? [],
  call: localConnectorCalls({ connectors, host: connectorDoorOf(host), fetch: network.fetch }),
});

const { connectionId } = await platform.connect({
  tenantId, scopeId, provider: 'acme.docbox', secret: { token: process.env.DOCBOX_TOKEN! },
});
await platform.bind(connectionId, { scopeId, operation: 'docs/land', permission: 'documents:land' });
await platform.sweep();
```

- `connect` probes the credential first, as the dashboard does, then grants the connection your
  declared standing grants on that scope.
- `sweep` runs one pass. There is no cron locally, so call it when you want one, or on a timer.
- `probe` and `probeCandidate` are there too.
- An event your connector routes is dispatched once the operation that emitted it has returned. A
  dispatch that fails is logged, and it is not retried.
- A connector the platform ships, such as Planima, runs beside yours when you name it in `platform`.
  It is answered by a mock or a recording, never by the provider:
  [Run it locally, against a mock](/connectors/planima#run-it-locally-against-a-mock).
- Do not also call `declareConnectorEvents` on the dev host. `devConnectorPlatform` registers the
  routed events itself.

**Held to your declared hosts.** Under `substrat dev`, the dev process is handed `substrat.outbound`
from your `package.json`, the same list a push sends. A request to any other host is not sent: your
connector gets the 403 the platform answers hosted, marked `x-substrat-egress: refused`, naming the
host. A dev script started without `substrat dev` is handed no list, and every host is refused.
A call that fails on that refusal says the platform refused it, hosted too, whatever your connector made
of the 403, so nobody is told to check their keys.

### Recorded calls

`substrat dev --connectors record` runs your connector against the provider and keeps every
exchange in `.data/connector-recordings/recording.json`. `substrat dev --connectors replay` answers
from that file instead, so you can run the connector again with no provider and no credential:

- A request is answered by its method and URL. Several calls to one URL are answered in the order
  they were recorded, and once they run out the last answer is repeated.
- A request with no recorded call fails, and the error names it. A replay repeats a recorded run
  from where that run started. So reseed your dev data (or reset the connector's cursor) before
  you replay.
- The hold to your declared hosts comes first in every mode, so a replay still refuses a host you
  do not declare.

**A recording holds your credential and the provider's data.** That is why it is written under
`.data/`, which a project made by `npm create substrat` does not commit. To keep one with your code,
for a test or for a colleague, scrub it first:

```bash
substrat recording scrub .data/connector-recordings/recording.json test/recordings/docbox.json \
  --secret-env DOCBOX_TOKEN
```

The scrub removes:

- credential headers, query parameters and body fields, judged by their names;
- the value of every `--secret-env` variable, wherever it appears;
- every e-mail address;
- every binary body.

It cannot know which other strings are a person's data, so read the file before you commit it. To
replay a kept recording, pass it as `file` to `devConnectorNetwork`. A recording outside `.data/`
that was not scrubbed is refused.

A suite that exercises several scopes can give each its own recording, a mock profile, with
`devConnectorProfiles`. Each profile is keyed on an exact tenant, app, environment and scope (`null`
for a connection-level call such as a probe), and is held in memory or read from a scrubbed file.
The app is the slug you pass `devConnectorPlatform` as `vertical`.
Pass its `networkFor` to `localConnectorCalls` as `fetchFor`, in place of `fetch`:

```ts
import { devConnectorProfiles } from '@substrat-run/adapter-sqlite';

const profiles = devConnectorProfiles({
  profiles: [
    { tenantId, app: 'acme-docs', environment: 'production', scopeId: null, recording: { file: 'test/recordings/probe.json' } },
    { tenantId, app: 'acme-docs', environment: 'production', scopeId, recording: { file: 'test/recordings/sweep.json' } },
  ],
});
const call = localConnectorCalls({ connectors, host: connectorDoorOf(host), fetchFor: profiles.networkFor });
```

A call no profile is keyed for, and a request its profile did not record, are refused; profiles never
fall back to the provider. Only `production` is selectable: a named environment's scopes are previews,
which reach no connector in a local run, so a profile for one is refused when the profiles are built.

## Push checks

`substrat push` refuses a connector that:

- has no dot in its name, or is defined twice;
- holds a standing grant your app does not declare, or one a published module reserves to the system;
- routes an event no module of your app emits.

A tenant can connect a provider only once the version your app **serves** declares it, and the
connection is granted that version's standing grants when it is created or its credential is
updated. A push that widens them reaches new connections only once it is promoted. Promoting does
**not** revisit existing connections yet: a grant you add stays absent, and a grant you remove stays
held, on a connection made before the promote, until the tenant reconnects it. A connection stays
listed and revocable on the dashboard even after a later version stops declaring its provider.

A connector's standing grants are part of your app's permission registry, so changing them moves
the permission digest a promotion asks you to acknowledge.

## Sharing it

A connector is a value, so it can live in its own npm package and several apps can import it. Each
app runs its own copy under its own `outbound` and grants, and its tenants' connections stay apart.
Listing a connector so that apps you do not own can bind it is not available yet.
