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
- [`src/routes.ts`](src/routes.ts): `POST /api/fixture/connect` writes a `connect-credential` request
  (`fixture/request-connect`) and answers the address of the platform's own form, where the invented key is typed.
  `POST /api/connection/bind` (`fixture/bind-stored`) then writes a `connection-bind` request for the connection the
  form stored. Neither calls up or holds a platform credential (K-58 step 6, #3374).
- [`src/host.ts`](src/host.ts): registers the connector's request type for routing only, which is what
  `declareWooCommerceConnector` does. `@substrat-run/connector-woocommerce` is private, so a fixture installed
  from npm writes the declaration out.
- [`public/index.html`](public/index.html): a button per step and a plain text result under each.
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
5. **Give both the recording**, for now:
   `substrat environment connector-recording answered woocommerce recordings/woocommerce.json` and the same for
   `refused`. An environment that holds a recording for the provider stores a connection's key unchecked and asks
   the provider nothing; one that holds none asks the store which account the key belongs to (WooCommerce is
   keyed on its store), and `shop.invalid` cannot answer, so that connect would be refused and stored nothing.
6. **Connect, in a browser, at each environment's preview address** (sign in there first: each preview has its
   own sign-in). Press **Store connection**. The platform's form opens: type `https://shop.invalid`, `ck_invented`
   and `cs_invented`, and save. Back on the page, press **Bind it**. Expect *Bind asked.* in both.
   The bind is not made by the press: it is a request the platform's drain runs after it, so give it that
   moment before the next step.
7. **Take the recording off `refused`:**
   `substrat environment connector-recording refused woocommerce --remove`. Its connection stays, and nothing
   asks the store: the choice is still `recorded-connections`, so every call it makes is refused, as one with no
   recording always is.
8. **Press, in a browser, at each preview:** **Complete order 10**, then **Read the requests** (press again if
   it still reads `pending`); then **Complete order 11** and **Read the requests**.

## What should show

| Environment | Order 10 | Order 11 |
|---|---|---|
| `answered` (holds the recording) | `ANSWERED from the recording`, and `order 10 landed here, the store said "completed"` | `REFUSED: … has no recorded answer for …`: the recording has no order 11 |
| `refused` (recording taken off in step 7) | `REFUSED: the environment 'refused' holds no recording for woocommerce, so a GET to shop.invalid is not sent anywhere. Give it a recording that has one (…)` | the same refusal |

Nothing was sent in either environment, at any step. Connecting stored an unchecked key because each held a
recording (step 5), and every later call was answered from the recording or refused by the platform: the refusal
names the method and host only. A `done` request therefore means answered from the recording here, and only here:
the store is `shop.invalid`, which cannot be reached, so nothing but a recording could have answered. The
platform's **Test connection** is not used, since it would ask the provider.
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

The local suite (`packages/control-plane-api/test/environment-recorded-fixture.test.ts`) runs steps 4 to 8 in their
order through the control plane's own connection relays (`relayConnectionUpsert`, `relayConnectionBind`, with the
provider's check made to throw) and then the real routed dispatch and the connector's own code over a SQLite host:
the same request answered in the first environment and refused in the second, and the mock store asserting it
received nothing. It does **not** run what a push
deploys: this app's module, routes and page, the sign-in, the platform's connect-credential form the page sends
you to, the connection-bind request the drain runs after **Bind it** (whose relay cores the suite does run), the
router, and the drain of the environment's own scope on TEST. Those are what the steps above show.
