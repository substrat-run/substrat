# studio-builder-offer fixture

A **test fixture**, not an example to copy. One small app that OFFERS `@substrat/studio.builder@1` (D-94), so that
the platform has an app to ask whether a person who signs in at it may build in the studio for a scope it holds. It exists
for the person who runs that flow end to end; nothing in the repository offered the contract before it, only tests.

Like `connector-callbacks` and the `environment-*` fixtures, it installs from npm and is not a workspace member: nothing in
CI builds, pushes or deploys it. No real login, credential or account is in it. Its worker entry (`src/worker.ts`) is the shape
`substrat entry` emits, written by hand.

## What it is

- `studio/may-build` is the offered member. The platform asks it as the module's system principal, with the login's issuer and
  subject, the verified address and the scope; it answers `allowed` when `builders` holds a row for exactly that issuer and
  subject, and no otherwise. It has no HTTP route and no person's role holds its key (`studio:answer`, reserved to a system
  principal in `PERMISSIONS.md`).
- `builders/allow`, `builders/remove` (POST `/api/builders`, `/api/builders/remove`) and `builders/read` (GET `/api/builders`):
  who may build, written by the `admin` role. The platform asks again within five minutes of a change, so a removal takes
  effect inside that.
- The events name a row's id, never the login.

## Running it

`pnpm install`, `pnpm run typecheck`, `pnpm run check` (the push's own gate). It was typechecked and `check`ed against the
`^0.306.0` releases of the kernel and adapters and `^0.294.0` of contracts; CI does not hold it, so run all three before a push.
It has not been run against a host. It is pushed by hand by whoever runs the flow; the tenant needs the `studio-builder-offer`
entitlement (D-20), which a platform operator grants before the install. An `admin` adds a login with `builders/allow`, using
the issuer and subject the scope's own sign-in proves; the studio's sign-in for that scope then asks this app.
