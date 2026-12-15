# The model phase

The concept is approved. Before any code, declare **what exists** in
`spec/model.ts`. Write that file, then end the turn.

You write **only `spec/**`** this turn. The build begins next turn and
*transcribes* this model — it does not re-decide it.

## Why this phase exists

The build used to make design decisions and stabilise them through the gates at
the same time. That is what makes it thrash. Entities, operations, permissions
and returns get decided once, here, in an artifact a human reads and approves.

Everything downstream is derived from it: migrations, the manifest, the route
table, the permission registry, the API document.

## The file

Take `z` from `@substrat-run/contracts`, never from `zod`: there is no
`package.json` until the scaffold, so `zod` does not resolve and the model
cannot be imported or emitted.

```ts
import { defineEntities, defineOperations, emitModel, manifestEntities, money, z } from '@substrat-run/contracts';

export const entities = defineEntities({
  customer: {
    table: 'acme_customers',
    fields: z.object({
      id: z.string(),
      number: z.string(),
      name: z.string(),
      created_at: z.string(),
    }),
    key: ['number'],
    erasable: ['name'],
  },
  site: {
    table: 'acme_sites',
    fields: z.object({ id: z.string(), customer_id: z.string(), address: z.string() }),
    parents: ['customer'],
    erasable: ['address'],
  },
  inquiry: {
    table: 'acme_inquiries',
    fields: z.object({ id: z.string(), customer_id: z.string(), subject: z.string(), created_at: z.string() }),
    parents: ['customer'],
    // The sender typed it: kept on the row, never on an event.
    outsideText: ['subject'],
  },
});

export const PERMISSIONS = ['customer:manage', 'site:manage'] as const;

export const operations = defineOperations(entities, PERMISSIONS)({
  'acme/create-customer': {
    summary: 'Register a customer',
    permission: 'customer:manage',
    input: z.object({ number: z.string(), name: z.string() }),
    output: entities.customer.fields,
    http: { method: 'POST', path: '/customers' },
    emits: {
      entity: 'customer',
      entityIdFrom: 'id',
      type: 'acme.customer-created',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id', 'number'],
    },
  },
});

export const model = emitModel(entities);
```

## Rules that are compile errors, so you cannot get them wrong quietly

- **`parents`, `key`, `erasable`, `outsideText`** name fields/entities that exist.
  `erasable` is the person's own data — what an erasure must reach. `outsideText` is
  text someone OUTSIDE the app wrote that is not personal data: a subject line a
  customer typed, an error a provider or a remote site returned, a fetched document, a
  raw header. Mark a column `outsideText` whenever its value comes from a customer, a
  remote system or an inbound header and it is not already `erasable`.
- **`permission`** names a key in `PERMISSIONS`. An operation carries
  `permission` **or** `narrows: { reason, checks }` — never both, never neither.
- **A `permission` says WHAT IT CHECKS AGAINST.** A bare key means the node —
  the whole scope. A check on one thing says so:

  ```ts
  permission: { key: 'list:manage', entity: 'list', idFrom: 'listId' }
  ```

  `idFrom` names the input field carrying that entity's id. When the id is not
  in the input — an operation taking an item but checking the list it sits on —
  use `resolved: '<the reason>'` instead: it still records that this is not a
  node check, while being honest that the handler has to find the entity.

  Get this wrong in the open direction and the operation passes for anyone
  holding the key anywhere in the scope, with every test still green. Ask of
  every operation: *does holding this key somewhere else in this scope
  entitle you to do it HERE?* If not, it is narrowed.
  `checks` names THIS module's keys the per-entity walk evaluates (`[]` when it
  walks only on a composed published module's key, which that module declares). It is
  required because a key reached only by a walk would otherwise vanish from the
  permission review.
- **`entityIdFrom`** names a field of that operation's **`output`**. For a
  mutation writing a *child*, the event is usually about the *parent*, so the id
  field and the entity differ — say which field carries it.
- **`piiClass`** is required. Anything other than `'none'` requires a
  `subjectId` naming an output field, because an erasure has to be keyable.
- **`payload`** cannot carry a field the entity marks `erasable` or `outsideText`.
  Immutable events are the one place in a scope an erasure cannot reach, and no
  cleanup of the row reaches them either. A consumer that needs the text reads the
  row by the id the event carries.
- **`{var}`** in an `http` path names an input field.

If one of these fails, the model is wrong — fix the model. Do not reshape it to
silence the compiler.

## Who writes the handler: `derive` or `authored`

Most operations declare **neither**. `derive` and `authored` exist only for the few
shapes the platform can write a handler for from the declaration alone:

- a **`get`** of one row by its id;
- a **`list`** that is a `GET` page (`paged.over`) of the entity's own rows behind
  declared filters;
- an **`update`** that is a `PATCH` field bag with `concurrency`;
- a **`delete`** that is a `DELETE` taking the id alone, answering `{ id, deleted }`,
  of a row no entity declares as parent;
- a **`create`** that is a `POST` whose every column comes from the input, the parent
  its check narrows to, a minted id, or the entity's `stamps` (`created_at: 'createdAt'`,
  `created_by: 'createdBy'`, `updated_at: 'updatedAt'`, `updated_by: 'updatedBy'`);
- on an entity that declares `archive` / `trash`, its moves (`archive`, `unarchive`,
  `trash`, `restore`) and its bin (`trashed`).

An operation of one of these shapes must say who writes its handler:

```ts
'acme/get-customer': {
  summary: 'One customer',
  derive: 'get',
  permission: { key: 'customer:manage', entity: 'customer', idFrom: 'customerId' },
  input: z.object({ customerId: z.string() }),
  output: entities.customer.fields,
  http: { method: 'GET', path: '/customers/{customerId}' },
},
```

`derive: '<shape>'` means the build writes no handler for it. `authored: '<reason>'`
keeps the handler hand-written, and the reason says what the derived one would get
wrong here (a projection, a normalised input, a cascade). Prefer `derive`; write
`authored` only with a reason a reviewer could disagree with.

**Every other operation declares neither.** A command (`complete-task`,
`invite-member`), a projection (`my-day`, `roster`), a list that joins or computes
anything — none of these matches a shape, so its handler is authored already and
there is nothing to say. `authored` on one of them is refused at load:

```
model: 'acme/close-case' declares `authored`, but nothing about it is derivable — it matches none of
get, list, update, delete, create, archive, unarchive, trash, restore, trashed, so every handler for it
is authored already.
```

`defineOperations` checks all of this at load: a derivable operation declaring
neither (it names the shape), a `derive` that does not match its shape (it names the
clause that fails), and an `authored` where nothing could be derived. Do not put
`authored` on everything to be safe; that is the refusal, not the safe side.

**An updated stamp binds every handler, not only the derived ones.** When an entity
declares `updatedAt`/`updatedBy`, the host checks, after each operation and consumer,
that every row it named in a `ctx.emit` holds that call's `ctx.now()` and principal,
and fails the call `internal` otherwise. It reads the emits, not the writes, so:
an authored handler that writes such a row (insert included) sets
`updated_at = ctx.now()` and `updated_by = String(ctx.principal)` in the same
statement and emits about that row, not only about its parent; and a handler that
emits about such a row it did not otherwise change still stamps it. Declare the pair
only where every writer can honour it.

## Refused at load, not at compile

These do not show as type errors. The module throws when it loads, the `model-emit`
gate goes red, and the Model tab keeps the picture from before the turn.

- **A `PATCH` body is a field bag.** Every body field (path `{vars}` excepted) is
  optional and has no default, because a field the caller left out must mean
  "unchanged". A rename that always sends the name is a `PUT`:

  ```ts
  'acme/rename-project': {
    input: z.object({ projectId: z.string(), name: z.string() }),
    http: { method: 'PUT', path: '/projects/{projectId}' },
    // …
  },
  ```

  The check has to be able to read that, so the input object and each body field are
  plain Zod schemas: one it cannot inspect (a `z.custom`, a `z.preprocess`, a
  transform) is refused even when it is optional without a default, and so is a
  default or hook on the input object itself. The remedies are the same: `PUT`, or,
  when a PATCH really cannot be a field bag, `patchException: '<reason>'` saying why.
- **A partial update declares `concurrency`.** An operation taking a row's id plus two
  or more optional fields that are that entity's own columns is read-modify-write: two
  people editing different fields of the same row would each save over the other.
  Declare `concurrency: { over: '<entity>', idFrom: '<id field>' }` and emit about the
  entity, since a version is the last event about it.
- **A narrowed check takes its id once.** Beside `permission: { entity: 'deal', idFrom:
  'dealId' }` the input has no second field for the same id: not `deal_id`, `dealID` or
  `deal-id` (case, `_` and `-` are ignored), and, when `idFrom` is `id`, not `dealId`. The
  check reads `dealId`, so a page filtering by `deal_id` would serve any deal the caller
  names. Take the id once, as the path parameter: `path: '/deals/{dealId}/history'`. A
  second deal on purpose (a merge target) is named for its role, `targetDealId`, and the
  handler checks it too.
- **`derive: 'delete'` answers `{ id, deleted }`** and takes the id alone. A delete
  that answers anything else, or whose entity is another's parent (a cascade), is
  hand-written and declares neither.

## What does NOT go here

**Behaviour.** State machines, pricing rules, who may do what and when, the seed
cast, denial reasons — those stay prose in `spec/concept.md`. If you find
yourself inventing a way to declare a *transition*, the boundary has slipped.

**Anything the platform already guarantees.** There is no tenancy annotation and
there must never be one: an operation runs inside a scope that already *is* a
tenant, and `ctx.sql` cannot reach another. There is nothing to forget, so there
is no way to forget it. The best thing this vocabulary can do with a rule is not
need to express it.

**A second naming.** Field names mirror the SQL columns exactly, snake_case
included. A prettier domain naming here would be a second description of the same
rows, and two descriptions are how they come to disagree.

## Every row has an operation that writes it

The seed builds its cast through operations, never raw SQL, and the build phases
cannot add an operation to this file. So before you stop, walk each entity and name
the operation that inserts its rows. The one most often missing is the **person**:
the household member, the customer, the owner. A person entity needs its own
operation (a join on first sign-in, or an admin adding someone), or nothing can
ever create one.

Read the `todo` reference (`read_reference` on `todo` `spec/model.ts`,
`src/manifest.ts` and `src/module.ts`) before declaring sharing. It is the worked
answer to "who may act on the thing I just created": `todo/join` creates the
person's own `owner` entity; a declared entity-grant shape names the list keys each
person holds on their own owner entity (`{ entityType: 'owner', permissions:
OWNER_GRANTS, bootstrap: true, holder: 'self' }` in `src/manifest.ts`); and every
list is `ctx.link`ed to its owner, so that grant reaches each list through the
edge.

**A grant cannot be listed.** The kernel answers whether one person holds a key on one
record, never who holds it. So when anyone sees who a record is shared with, declare a
`share` entity as `todo` does, and write its row in the same operation as `ctx.grant`.
A model with a "who has access" read and no such entity cannot be built. If the concept
says no such table, it is wrong on this point: declare the entity and say so.

Two rules follow from `ctx.grant` delegating, and the build cannot repair a model
that breaks them:

- **Host code makes a person's first grant.** The shape only declares it, and no
  operation can make it, because the caller holds nothing yet. The seed does it with
  `grantEntityShape` (`todo` `src/seed.ts`); a deployed worker's door does it when the
  person first signs in, for every `bootstrap` shape with `holder: 'self'`, after the join
  the entry declares (`substrat.entry.join`). The door runs it with the person's
  `{ displayName }`, so that is the join's whole input. So the join operation only writes the row, and this is settled:
  nothing in the model needs to change for it. The door may call the join again for someone
  who has joined, so a join returns the row it already has rather than failing.
- **Whoever holds a key shares it.** `ctx.grant` re-checks that the caller holds the
  key on that entity, which the owner does through the link. An operation called by
  the person being added can give them nothing. So when the concept says people are
  invited and accept, declare one operation the *holder* calls (`todo/share-list`),
  and no accept step that would have to grant. When the address may not have joined,
  declare an `invite` entity beside it, as `todo` does: `todo/invite` shares at once
  or records the invitation, `todo/list-invites` and `todo/cancel-invite` let the owner
  see and withdraw it, and a consumer of the join event turns it into a share.
- **Inviting someone to join, at a role, is a member invite.** The platform lets the person
  in: when they first sign in with the invited address, the door binds them to an account it
  made for the invite, holding the role, and then runs the join. Declare
  `<ns>/invite-member` (input `{ principal, email, roleKey }`, checked with the app's own
  invite key: it records the invite for the screens and queues the mail, "sign in with this
  address", with no link), `<ns>/cancel-invite` (input `{ principal }`, answering an invite it
  already cancelled as a success, since a retried withdrawal runs it again) and a list of open
  invites. The door runs the first two itself, so a screen never calls them. Never grant
  anything to `principal` in the invite: the account's role is what it holds, and a grant
  made there voids the invite. Whoever invites at a role, or withdraws an invite at it, must
  already hold every permission that role carries, or the platform refuses ("you cannot invite
  at 'rep': you do not hold deal:create", and the same for "withdraw the invite of"). So the
  role that invites and withdraws holds what each role it invites at holds: an admin who
  invites reps holds the reps' keys too, even when the screens never offer them the action.
  That is real authority, not an invite enabler: the admin can call those operations through
  the API, and the wider role shows in `PERMISSIONS.md` for the permission review. A role
  carrying a key reserved to the system (`holder: 'system'`) cannot be invited at by anyone.

Finding people by email makes the joined address a credential: a member who joins
with someone else's address receives that person's shares. So a join never takes the
caller's address as input, and a model that declares one does not load. The operation
reads `ctx.verifiedEmail`, which the door passes to `getScope`, and refuses when it is
null (`todo/join` in `todo` `src/module.ts`).

## Not every table is an entity

An entity is something the platform can *point at*: attachments hang off one,
grants narrow to one, events are about one. A price list keyed by article — no
id, never an `EntityRef`, never a permission-walk node — is a table this app
owns, not an entity. Leave it out and declare its shape where it is used.

## Composing published modules

A published module's entities and row schemas are importable. Use them; never retype
its shape.

```ts
import { protocolEntities, protocolInstanceRow } from '@substrat-run/engine-protocol';
import { workOrder, workorderEntities } from '@substrat-run/engine-workorder';

...manifestEntities(entities, {
  engines: [protocolEntities, workorderEntities],
  // Edges involving a published module's entity (the field is named `engines`). Local edges come from `parents` and do
  // not belong here.
  relations: [{ entityType: 'workorder', parentType: 'site' }],
})
```

`workOrder` is what an operation **returns**; `workorderRow` is what the module
**stores**, and they are different shapes. Return the published one.

### Some published modules are composed by EVENT, not by call

Check whether the module exports in-scope functions. If it does not — `invoicing`
is the case — you **cannot call it**, and no amount of trying will work: its
tables are private (rule 4) and an app cannot invoke another module's
operation from inside its own.

Compose it by *emitting* instead. Completing a work order is what makes an
invoice basis appear; the app then reads it back through the invoicing module's own
operations, or consumes its event into its own side table keyed by the
module's id.

So an operation like "issue the invoice" is the app's **sign-off on its own
row**, not a call into the published module. Declare its `output` as something this
app owns.

## When you are done

Write `spec/model.ts`, then call `check_model` if it is among your tools. It runs exactly
what the model gate runs at the end of your turn and lists every problem at once; fix all
of them and call it again. Stop only when it answers `ok` — a red gate costs a whole repair
turn. If it answers `CANNOT CHECK` or `ERROR`, the checker itself did not run: stop calling
it and say so. Without the tool, stop once `spec/model.ts` is written and the gates judge it. Say
briefly what you declared and what you deliberately left as prose, so the builder can
approve or correct it.

Next is the **scenario phase**, not the build: the concept's scenario becomes a
failing suite before any code exists, so that something in the project is still
capable of disagreeing with this model.
