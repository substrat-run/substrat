# supervised-broker fixture

A **test fixture**, not an example to copy. It is the one app in the repo whose declaration asks for
both halves of Track B (25a, #3466): its scopes run in a facet (`substrat.entry.scopes: "supervised"`)
and its delivery broker runs as a facet too (`substrat.entry.broker: "supervised"`). It exists so a
person can push it to TEST under an owned slug and watch the ordinary broker lifecycle on a deployed
script, with no external account and no customer.

It is the environment-effects fixture's app (one entity, three operations, two worker-only routes),
renamed and declared supervised. It installs from npm and is **not** a workspace member, so no
workspace gate reads it. The worker entry `src/worker.generated.ts` is rendered by `substrat entry`.

## Why `scopes: "supervised"` and not `"new-supervised"`

The broker may be declared beside either spelling, and only beside one of them
(`supervisedBrokerDeclarationRefusal`): its supervisor reaches the app's scopes through their
supervisor. `"new-supervised"` is for an app that already has scopes, or broker objects holding rows,
which stay objects. A brand-new slug has neither, so the plain spelling is enough here. Do **not** push this over a slug that already has scopes:
the scope fence refuses a supervisor over an existing scope, and a broker object holding rows is
refused likewise (`holdsBrokerData`, scope-facets.md §8).

## Push it (TEST only)

```sh
pnpm install --ignore-workspace
pnpm typecheck
pnpm run push      # renders the entry, then `substrat push` to the plane you are logged in to
```

`substrat push` asks the control plane for the `scope-facet` and `broker-facet` features and refuses
unless it lists both; that is `SCOPE_FACETS` and `BROKER_FACETS`, each
opening every app or the apps it names. `substrat push
--check` refuses by itself, since nothing offline can say a plane ships them. Never push to production.

## What to look at

The lifecycle the fixture drives is an intent's: a scope commits `fixture/queue-mail`, which writes a
`send-email` intent; the scope hands it to its broker after commit (the broker's live receiver), the
broker asks the control plane to drain it, and the settlement is written back where the app reads it.

1. Sign in, queue a mail (`POST /api/mails {to}`) and read `GET /api/mail-requests`: the request
   settles with `status`, `attempts` and a message id. That is handoff, delivery and ack through the
   supervised broker. (The email-sender capability is a staff step, as in the environment fixture.)
2. Provision a second scope of the app and queue again: a fresh scope takes the same path.

What a person cannot do from here is reset the broker's object on demand: that recovery (a handoff,
its alarm and a retry surviving a reset) is held in local workerd by
`packages/adapter-cloudflare/broker-facets/`, and a deployed one is seen only when a deploy or an
eviction happens to cause it. The fixture adds no fault injection.
