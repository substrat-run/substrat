# environment-recorded fixture

A **test fixture**, not an example to copy. One small app that lets a person prove on TEST that a named
environment's connector call is **answered from a stored, scrubbed recording**, and that the same call in an
environment that holds **no recording is refused**, with nothing sent to the outside in either case
(D-93, Q4: `recorded-connections`).

Like `examples/environment-effects` and `examples/environment-edge`, it installs from npm and is not a
workspace member, so no workspace gate reads it. Its worker entry (`src/worker.generated.ts`), `model.json`
and `PERMISSIONS.md` are emitted by `substrat entry` and `substrat surface`.

No real account, store or credential is involved. The store is `https://shop.invalid`, a name that never
resolves, and its key is an invented pair the app's route stores. The only thing that can answer a call is the
environment's recording; with none, there is nothing to answer it.

## What it is

- [`spec/model.ts`](spec/model.ts), [`src/module.ts`](src/module.ts): two operations a person uses, and the
  landing the connector writes through.
  - `POST /api/orders/complete {orderId}` queues the WooCommerce connector's `order-complete-requested`
    write-back for one order, through the connection the scope holds.
  - `GET /api/requests` reads what became of each request (`done`, or `failed` with the platform's refusal
    text) and which orders landed.
  - `fixture/record-commerce` is the app's declared WooCommerce landing (`bind: 'on-request'`). The connector
    writes the order it completed through it, as the connection.
- [`src/routes.ts`](src/routes.ts): `POST /api/fixture/connect`, the one call only the worker can make. It stores
  the scope's own WooCommerce connection through the platform's connection relay and binds it. Nothing is typed in.
- [`src/host.ts`](src/host.ts): registers the connector's request type for routing only, which is what
  `declareWooCommerceConnector` does. `@substrat-run/connector-woocommerce` is private, so a fixture installed
  from npm writes the declaration out.
- [`public/index.html`](public/index.html): three buttons and a plain text result under each.
- [`recordings/woocommerce.json`](recordings/woocommerce.json): the scrubbed recording for `answered`: the
  two calls the connector makes to complete invented order 10 (`GET` then `PUT /wp-json/wc/v3/orders/10`).
  Do not edit it by hand: `packages/control-plane-api/test/environment-recorded-fixture.test.ts` records the
  same calls against the connector's mock store and fails if this file differs.

## The steps

Needs `ENVIRONMENT_RECORDED_CONNECTIONS=on` in the control plane (TEST sets it; production never does).

1. **Push.** In this directory: `pnpm install`, `pnpm typecheck`, `pnpm run push`.
2. **Install.** `substrat install environment-recorded` in the TEST workspace, and sign in at the install once so
   its owner seat exists.
3. **Make two environments of it.** For each name `answered` and `refused`:
   `substrat preview create --tag <name> --ttl none`, then `substrat environment add <name>`.
4. **Choose the same effects for both.**
   `substrat environment effects answered recorded-connections` and
   `substrat environment effects refused recorded-connections`.
5. **Give one of them the recording.**
   `substrat environment connector-recording answered woocommerce recordings/woocommerce.json`.
   Give `refused` none.
6. **Press, at each environment's preview address** (sign in there first: each preview has its own sign-in):
   1. **Store connection**. Expect: *Stored and bound.* (in both: with a recording, or none, the key is stored
      unchecked and no call is made with it).
   2. **Complete order 10**, then **Read the requests** (press again if it still reads `pending`).
   3. **Complete order 11**, then **Read the requests**.

## What should show

| Environment | Order 10 | Order 11 |
|---|---|---|
| `answered` (holds the recording) | `ANSWERED from the recording`, and `order 10 landed here, the store said "completed"` | `REFUSED: … has no recorded answer for …`: the recording has no order 11 |
| `refused` (holds none) | `REFUSED: the environment 'refused' holds no recording for woocommerce, so a GET to shop.invalid is not sent anywhere. Give it a recording that has one (…)` | the same refusal |

In neither environment was anything sent: the refusal names the method and host only, and `shop.invalid` has
no address to answer. The platform's own **Test connection** is not used, since it would ask the provider.
Production shows nothing new: the install is never given `recorded-connections`, and the connection and the landed
orders above belong to the environments' scopes alone. Read the install's `GET /api/requests` to see it empty.

## Clean up

```sh
substrat environment connector-recording answered woocommerce --remove
substrat environment effects answered none
substrat environment effects refused none
substrat environment rm answered --delete-data
substrat environment rm refused --delete-data
```

Then remove the install and the app from the registry (the dashboard, or the control plane's API) if it was
pushed only for this. Each environment's connection goes with its scope.

## What only a deployed run shows

The local suite (`packages/control-plane-api/test/environment-recorded-fixture.test.ts`) runs the control plane's
real routed dispatch and the connector's own code over a real SQLite host: two environments given
`recorded-connections`, one with this recording and one with none, the same request answered in the first and
refused in the second, and the mock store asserting it received nothing. It does **not** run what a push
deploys: this app's module, routes and page, the sign-in, the control plane's HTTP doors the route calls
(`/internal/connections/upsert` and `/bind`), the router, and the drain of the environment's own scope on
TEST. Those are what the steps above show.
