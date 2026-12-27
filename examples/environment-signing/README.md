# environment-signing fixture

A **test fixture**, not an example to copy. One small app that lets a person prove on TEST that a named
environment given connections of its own **sends ONE signing request through the Scrive account it owns**, and
that the document lands in that account and **never in the tenant's** (D-83, step 6: "a Scrive account is an
environment's own alone").

Like `examples/environment-effects`, `examples/environment-edge` and `examples/environment-recorded`, it
installs from npm and is not a workspace member, so no workspace gate reads it. Its worker entry
(`src/worker.generated.ts`), `model.json` and `PERMISSIONS.md` are emitted by `substrat entry` and
`substrat surface`.

Nothing real is asked of anyone but the owner of the account: the signer's address is invented
(`signer@example.invalid`), the document is a one-page attestation sheet the connector writes, and the only real
thing is the **Scrive sandbox account** the environment is given, which the owner connects through the
dashboard, never through this app.

## What it is

- [`spec/model.ts`](spec/model.ts), [`src/module.ts`](src/module.ts): two operations the page presses.
  - `POST /api/signatures/ask` makes an agreement, defines the engine's one document template the first time,
    and composes `@substrat-run/engine-protocol` BY CALL in one transaction: `instantiateProtocol`,
    `bindDocument`, `requestSignatures` (method `scrive`, ONE party). The engine seals the signer's address to
    the scope's own connection key and emits `protocol.signatures-requested`; the platform's drain runs the
    Scrive connector's dispatch through the connection the scope owns.
  - `GET /api/signatures` reads the engine's requests (`pending`, then `signed`) and the platform's deliveries
    of them (`done`, `failed` with the platform's refusal, or `pending` with why it waits).
- [`src/host.ts`](src/host.ts): registers the connector's events for routing only
  (`scriveRegistrations()` from `@substrat-run/connector-scrive`); a hosted scope makes no call itself.
- [`src/provision.ts`](src/provision.ts): the engine, the module and the one role.
- [`public/index.html`](public/index.html): two buttons and a plain text result under each.

## Read first: this app cannot tell an install from an environment

The platform hands an app no fact about which it is in (the routed node is a tenant, a scope and a surface; the
operation context has no environment), and a hostname is not a safe thing to guess from. So the app cannot refuse
the install, and **Ask at the install's address would send through the tenant's own account**. Two things keep
that from happening:

- Precondition: the TEST workspace holds NO Scrive connection of its own, so the install has nothing to send through.
- Never press Ask at the install's address: it would use the tenant's account. Run it only in the environment.

## The steps

Needs nothing switched on in the control plane beyond what an environment with `own-connections` already
uses. The tenant needs the `protocol` and `environment-signing` entitlements.

1. **Push.** In this directory: `pnpm install`, `pnpm typecheck`, `pnpm run push`.
2. **Install.** `substrat install environment-signing` in the TEST workspace, and sign in at the install once so
   its owner seat exists.
3. **Make an environment of it**, for example `sandbox`:
   `substrat preview create --tag sandbox --ttl none`, then `substrat environment add sandbox`.
4. **Give it connections of its own:** `substrat environment effects sandbox own-connections`.
5. **Give it a Scrive account of its own**, the environment's: in the dashboard, the environment's Settings →
   Integrations, connect Scrive with a **sandbox** account that is not the tenant's. This is the
   environment's only Scrive account (see the precondition above).
6. **Press, in a browser, at the environment's preview address** (sign in there first): **Ask** once, then
   **Read** (press again while it reads `pending`). Never press Ask at the install's address: it would use the tenant's account.

## What should show

| Where | What |
|---|---|
| The page, **Read** | one delivery that reads `SENT (done)`, and one signature `pending` (`protocol pending_signature`) |
| The environment's own Scrive account | ONE document, `Fixture agreement`, with the invented signer's address |
| The tenant's Scrive account (if it has one) | nothing new: no document made by this run |
| The install's `GET /api/signatures` | an empty list: the request is the environment's scope's alone |

Signing the document at Scrive (optional) turns the signature to `signed` after the platform's next read of the
account, with the document's id in the page's line.

Before step 5, **Ask** answers `pending` with `owns no live 'scrive' connection`: the environment waits for an
account of its own, and the tenant's is never used in its place. Taken back (`environment effects sandbox none`),
it is inert again: **Ask** is refused.

## Clean up

```sh
substrat environment effects sandbox none
substrat environment rm sandbox --delete-data
```

Remove the environment's Scrive connection in the dashboard, and the install and the app if it was pushed only
for this. The document at Scrive is the sandbox account's own, and is deleted there.

## What only a deployed run shows

The local suite (`connectors/scrive/test/environment-signing-fixture.test.ts`) copies this app's module and
model under that package and runs steps 4 to 6 through the control plane's own relay and routed dispatch over a
SQLite host and the connector's mock: one document in the environment's account and none in the tenant's, the
signature read back through the same account, and the wait for an account. It does **not** run what a push
deploys: the entry, the page, the sign-in, the router and the platform's drain of the environment's own scope on TEST.
