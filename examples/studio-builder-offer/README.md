# studio-builder-offer fixture

## Permission keys (read before any PR)

| Key | What it allows | Who holds it |
|---|---|---|
| `builders:manage` | Let a login build for this app's scopes, or stop it | the `admin` role (the owner seat) |
| `builders:read` | See which logins may build | the `admin` role |
| `shelf:read` | See the things on the shelf, a fixed list | the `admin` role, and a plugin bound to `@fixture/shelf@1`, on the scope it is bound to |
| `studio:answer` | Answer the platform when it asks whether a login may build | **no person**: reserved to a system principal (`holder: 'system'`); the offer seats it for the module's own system principal. `substrat push --check` refuses a role that carries it |

One table, `builders` (issuer, sub), in the fixture's own scope database; one migration, inside the fixture. Its entitlement key is
`studio-builder-offer`. The table declares no erasure, so use invented people only: a person's erasure would not reach it.

A **test fixture**, not an example to copy. One small app that OFFERS `@substrat/studio.builder@1` (D-94), so that
the platform has an app to ask whether a person who signs in at it may build in the studio for a scope it holds. It exists
for the person who runs that flow end to end; nothing in the repository offered the contract before it, only tests.

Like `connector-callbacks` and the `environment-*` fixtures, it installs from npm and is not a workspace member: nothing in
CI builds, pushes or deploys it. No real login, credential or account is in it. Its worker entry (`src/worker.generated.ts`)
is rendered by `substrat entry` with the `@substrat-run/model-emit` it pins; CI's `fixture-entries` job re-renders it with those
pins and refuses a difference, and that is all of this app CI looks at.

## What it is

- `studio/may-build` is the offered member. The platform asks it as the module's system principal, with the login's issuer and
  subject, the verified address and the scope; it answers `allowed` when `builders` holds a row for exactly that issuer and
  subject, and no otherwise. It has no HTTP route and no person's role holds its key (`studio:answer`, reserved to a system
  principal in `PERMISSIONS.md`).
- `shelf/list` (GET `/api/shelf`) answers three fixed things, and is the one member (`list`) of `@fixture/shelf@1`, which this app
  offers as well. A plugin built in the studio for a scope must use a contract the scope's app offers, and the studio does not
  show a builder the one the platform itself calls, so the shelf is what a plugin for this app is built on.
- `builders/allow`, `builders/remove` (POST `/api/builders`, `/api/builders/remove`) and `builders/read` (GET `/api/builders`):
  who may build, written by the `admin` role. The platform asks again within five minutes of a change, so a removal takes
  effect inside that.
- A subject that starts with `fail-` makes `studio/may-build` throw, whatever `builders` holds, so a run can show what the platform does when the app does not answer.
- A repeated `builders/allow` for a login already let in changes nothing and emits nothing. The events name a row's id, never the login.

## Running it

`pnpm install`, `pnpm run typecheck`, `pnpm run check` (the push's own gate). It was typechecked and `check`ed against the
`^0.306.0` releases of the kernel and adapters and `^0.294.0` of contracts; CI holds only its worker entry, so run all three before a push. `typecheck` and `check` refuse a
stale entry and never write one: `pnpm run entry` does, and so does `pnpm run push`.
It has not been run against a host. It is pushed by hand by whoever runs the flow; the tenant needs the `studio-builder-offer`
entitlement (D-20), which a platform operator grants before the install. An `admin` adds a login with `builders/allow`, using
the issuer and subject the scope's own sign-in proves; the studio's sign-in for that scope then asks this app.
