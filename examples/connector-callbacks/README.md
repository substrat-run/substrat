# connector-callbacks fixture

A **test fixture**, not an example to copy. One small app with two connectors of its own, for the person who
tries two switches on TEST: a provider's **webhook** the platform verifies before the app runs (D-100,
`CONNECTOR_WEBHOOKS`) and a **consent round** the platform runs for a connector that declares `oauth` (D-91,
`APP_CONNECTOR_OAUTH`).

Like `examples/environment-effects`, `environment-edge` and `environment-recorded`, it installs from npm and is not
a workspace member. Its worker entry (`src/worker.ts`) is written by hand, because the generated entry mounts no `connectors` module
yet and the connector routes would answer 501; `model.json` and `PERMISSIONS.md` are emitted by `substrat surface`. No real account, provider, secret or address is in it, and nothing here
is deployed by a workflow.

## What it is

- [`src/connectors.ts`](src/connectors.ts), read by `substrat push` through `substrat.connectors`:
  - `fixture.hook` declares `webhook: { scheme: 'github', secretField: 'signingSecret' }`. The secret is typed by
    the person running the trial, goes nowhere (`sentTo: { hosts: [] }`) and is withheld from the app's code. `handle`
    lands ONE row per bound scope, keyed by the delivery's id, so a repeated delivery lands once.
  - `fixture.idp` declares `oauth` and holds no credential. Its provider host is the one entry of `substrat.outbound` in
    `package.json`, which the push and the deployed worker both read: edit it once before the push. With none
    listed, `fixture.idp` is not declared at all (no stand-in host), the app's round button answers 409, and the
    webhook half pushes and runs as it is.
- [`spec/model.ts`](spec/model.ts), [`src/module.ts`](src/module.ts): `GET /api/deliveries` reads what landed, and
  `callbacks/land` is the landing `fixture.hook` writes through, as the connection (its key, `callbacks:land`, is
  the connector's standing grant and no role's).
- [`src/routes.ts`](src/routes.ts): the two calls only the worker can make. `POST /api/callbacks/hook {signingSecret}`
  stores the scope's `fixture.hook` connection and binds it; `POST /api/callbacks/idp` asks the platform for the
  consent round's address.
- [`public/index.html`](public/index.html): the buttons.

## What is held where

`packages/control-plane-api/test/connector-callbacks-fixture.test.ts` copies the connectors and the module under that
package and checks: the declarations a push carries, a call signed with the typed secret accepted through the
control plane's own ingress and landed once (and once only when repeated), and a wrong or missing signature
refused with one 404 and nothing run. **Not held by any local test:** the two routes in `src/routes.ts` (they need a
control plane), the consent round, and `fixture.idp`'s `probe` (it needs a provider).

## Running it

`pnpm install`, `pnpm run typecheck`, `pnpm run check` (the push's own local gate). A run on TEST is the
runbooks' business, not this file's.
