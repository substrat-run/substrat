# environment-effects fixture

A **test fixture**, not an example to copy. It exists so a person can prove on TEST that a named
environment given connections of its own (D-83, #3530 step 6) reconciles when its own connection is
stored, and sends its queued mail through that connection, with no external account.

It installs from npm and is **not** a workspace member, so no
workspace gate reads it. Its worker entry (`src/worker.generated.ts`) is checked in: `substrat entry`
renders it, a push renders it again, and `typecheck` and `check` refuse one that no longer matches.

## What it is

- [`spec/model.ts`](spec/model.ts) — one entity (`mail`) and three operations: queue a mail as a
  `send-email` intent (`POST /api/mails {to, from?}`), read what the platform made of every queued
  mail (`GET /api/mail-requests`: status, attempts, refusal, message id), and ask the platform's form
  to store a **loopback mail** connection (`fixture/request-connect`, a `connect-credential` intent:
  the scope's own by default, or the tenant's).
- [`src/routes.ts`](src/routes.ts) — `POST /api/fixture/connect {owner}` writes that request and answers
  the address of the platform's form for it. The person types the sender addresses there, and the
  platform stores the connection and sends the browser back. The fixture makes no up-call and holds no
  platform credential (K-58 step 6, #3374). The synchronous mail relay it used to call is not used.
- [`public/index.html`](public/index.html) — a page with one button per call, printing each answer
  as it came.

Loopback mail is a control-plane connector (`apps/control-plane/src/loopback-mail.ts`) offered only
where the control plane sets `LOOPBACK_MAIL=on`, which TEST does and production never does. It
delivers to the control plane's log: one `loopback-mail` line per message, naming the connection,
its owner scope and the message id.

## Push it

```sh
pnpm install
pnpm typecheck
pnpm run push      # renders the entry, then `substrat push` to the plane you are logged in to
```

It has a `pnpm-workspace.yaml` of its own, so a push packs this app and not the repo around it (#4433).

The app needs the email-sender capability (staff) before either mail path sends anything.
