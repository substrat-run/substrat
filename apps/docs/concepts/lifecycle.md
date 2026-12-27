# Lifecycles

An entity with a `status` column has a state machine. Before #844 that machine was written
down twice: once as the column's enum, and once as guards scattered through the operations
that move it.

```ts
// the enum, in entities.ts
status: z.enum(['planned', 'in_progress', 'completed', 'closed']),

// the machine, in index.ts — six call sites, held to that enum by nothing
requireStatus(row, 'planned', 'in_progress');
```

A **lifecycle** is that machine, declared once, beside the entities and operations it
already draws on.

```ts
import { defineLifecycles } from '@substrat-run/contracts';

export const workorderLifecycles = defineLifecycles(
  workorderEntities,
  workorderOperations,
)({
  workorder: {
    field: 'status',
    initial: 'planned',
    states: {
      planned: {
        on: { 'workorder/start': 'in_progress' },
        allow: ['workorder/assign', 'workorder/report-time', 'workorder/report-material'],
      },
      in_progress: {
        on: { 'workorder/complete': 'completed' },
        allow: ['workorder/report-time', 'workorder/report-material'],
        extensible: true,
      },
      completed: { on: { 'workorder/close': 'closed' } },
      closed: { terminal: true },
    },
  },
});
```

## `on` and `allow` are different things

`on` is an **edge**: the operation moves the entity to the named state.

`allow` is a **precondition**: the operation is legal in this state and changes nothing.

The distinction is not cosmetic, and it came from counting. Of the nine `requireState` call
sites in the booking module, several gate operations that move no state at all — attaching
a note to a reservation checks that it is `held` or `confirmed` and leaves it exactly where
it was. A format with only edges would have described the majority of those guards as
transitions, and the emitted diagram would have grown a self-loop for every note anyone can
write.

**Absence means "not governed", never "forbidden".** `workorder/get` appears nowhere above
because no state gates a read. A lifecycle describes which mutations a state admits; an
operation it has never heard of is simply not its business.

## What the compiler checks

The declaration is checked against the two things it names, which is the whole reason it is
TypeScript rather than a schema file:

| You write | It is checked against |
|---|---|
| `field: 'status'` | the entity's own fields |
| a state name | the values that field can hold |
| `initial` | the declared states |
| an edge target | the declared states |
| an operation id | the module's declared operations |
| an `onEvent` event type | the event types the module consumes |

Two of those bite in both directions. A state the column cannot hold is refused — and so is
a value the column *can* hold that the machine has never heard of, which is where an entity
goes to get stuck. Add a fifth value to the enum and forget the machine, and the build
fails.

::: tip Why one check runs at runtime
A `states` object carrying a key the enum does not have compiles clean however the
constraint is written — TypeScript applies no excess-property check when a value satisfies a
generic constraint. That check therefore runs at module load, where it can actually bite. A
check that reads like it works and does not is worse than an absent one.
:::

## What a lifecycle cannot say {#what-a-lifecycle-cannot-say}

The omissions are the design. There are no actions, no effects, no `context`, no parallel
regions, no timers and no expression language.

An edge names the operation that performs it and stops. The operation keeps its body, its
permission check, its writes and its events. The moment an edge can carry a condition, this
is BPMN in TypeScript — [the tarpit](/guide/comparisons) the platform named in the same
breath as adopting durable execution.

**Durable execution is a separate concern.** Retries, sleeps and fan-out are the outbox and
the sweeper, not this. A lifecycle says which states exist and which operation moves between
them. It never says *when*, and it never runs anything.

**Guards are not declared here either.** A guard is wired in the manifest as
`{ before, predicate, config }` and evaluated by the kernel inside the guarded operation's
own transaction. Every edge names its operation, so a guard on the operation already *is* a
guard on the edge — the emitters join the two rather than making anyone write it twice.

## An edge an event consumer performs {#event-edges}

Some state changes are not made by an operation. A container pass ends, the scope announces
`job.run-ended`, and the *consumer* of that event writes the new state. There is no operation
to name, so a state may also declare `onEvent`: the event types whose registered consumer
moves the entity out of it.

```ts
export const encodeLifecycles = defineLifecycles(
  encodeEntities,
  encodeOperations,
  ['job.run-ended'], // what the module consumes — or its `consumers` map itself
)({
  episode: {
    field: 'status',
    initial: 'queued',
    states: {
      queued: { on: { 'encode/start': 'encoding' } },
      encoding: { onEvent: { 'job.run-ended': 'encoded' } },
      encoded: { terminal: true },
    },
  },
});
```

`job.run-ended` names a person when the run does: the subject the run was started with, or the
person who started a process. A job an operation starts names nobody. A named run's end is emptied
when that person is erased. **An event erased before it is delivered reaches the consumer without a
payload**, so a strict parse throws and the delivery is dead-lettered, and the events after it are
still delivered.

The consumer asks the way an operation does, with the event type where the operation's name
goes: `assertTransition(lc, 'episode', row.status, 'job.run-ended')`. `lint:lifecycle-writes`
therefore holds a consumer's state write to the same question as an operation's.

An event edge is checked like any other, and one thing more: the event type must be one the
module consumes. The third argument of `defineLifecycles` is that list, or the `consumers` map
whose keys are the types. An edge naming an event outside it is a compile error and a refusal at
module load, and so is one when no third argument is given. An event type may not also be an
operation id in the same state.

Two states may list the same event, each with its own target. One state holds one target per
event: a consumer whose outcome depends on the payload (success to one state, failure to another)
is declared as two events, or stays an operation's business. The lifecycle never branches.

It is emitted as `onEvent` beside `on` in `model.json`, drawn in the model view and in the
Mermaid diagram as `event job.run-ended`, and rendered as an XState transition on the event
type. A lifecycle that declares none emits exactly what it did before. Adding, removing or
retargeting one is ranked as the same change to an operation edge is.

## Substates

A state marked `extensible: true` admits app substates: `in_progress` refines into
`awaiting_parts` or `pending_customer_approval` without the published module learning either word.
Transitions *within* one of the module's states are the app's; transitions *between* its states
stay the module's, so no substate path can skip `completed`.

An invariant-bearing state declares nothing. `completed` and `closed` carry billing
consequences, and the absence of the flag is how they say so.

## What it is used for

**Enforcement.** `assertTransition` replaces every hand-written guard and throws the
platform's own `conflict` with `reason: 'invalid_transition'` — which is also how two demos
that were throwing a bare `Error`, and returning a 500 where every published module returns a 409,
came back onto the contract.

**A refusal is recorded.** A refused move rolls its operation back, and used to leave no trace:
the denial log holds permission refusals, the outbox holds what committed. Now the kernel
writes the attempt — which record, the state it was in, the operation, where that operation
leads when it is legal, who tried and in which call — to its own table after the rollback,
the way a denied permission is recorded. Pass the record as `assertTransition`'s last
argument, `{ entityType, entityId }`, so the attempt counts against it. Without it the
refusal is still recorded, with the record unknown. The process map draws these as red
stubs out of the state the record was in, and the details never reach the HTTP caller:
the response is the same `conflict` it always was. The rows themselves are read through
`HostAdmin.listRefusals`, narrowed by record, actor, call or kind, the way the denial log is.

A guard that refuses is recorded the same way. When a [manifest-declared
guard](/concepts/modules) throws a `conflict` before the operation it stands before, the kernel
writes a row of kind `guard`: the predicate's name, the operation, the `reason` it refused with
(`protocol_required`), the actor and the call. The row has no state, because the kernel ran
the guard and does not know what state the record behind it was in. A predicate names its
record with `nameRefusedRecord(err, { entityType, entityId })` on the error it throws, as
`protocol/all-signed` does. Only a `conflict` counts as a refusal. A predicate that fails some
other way, or a guard whose predicate no module contributes, still blocks the operation but
leaves no row. A guard an app composes into its own operation (calling `requireSigned`
itself) is the app's code, and its `conflict` is not told apart from any other.

Neither kind of row carries the error's message, the operation's input or a guard's config,
so there is nothing in one for a subject erasure to rewrite. What a row does carry is held to
the model's own vocabulary. The state is kept only when the lifecycle declares it: a record
whose status column holds anything else is recorded as `undeclared`, never as what the column
held. The record's type is kept only when it is spelled as an entity type (the grammar
`ctx.link` holds one to, at most 64 characters), and `undeclared` otherwise; the record's id
is kept as given, because it is the key every log joins on. The reason is kept only when it
is a code (the snake_case problem codes are written in,
at most 64 characters), and `unrecognized` otherwise. Like denials, the rows drain rather than
expire.

**Review.** `pnpm lint:model` re-emits the machine into `model.json`, and CI re-emits with
`--check`. A redirected edge or a state that stops admitting substates has to appear in a PR
diff, the same way [`lint:permissions`](/concepts/permissions) makes a widened role appear
in one. Widening a state machine is no less consequential than widening a role, and until
now it was a one-line change to an `if`.

**Derivation.** The machine emits to an [XState v5](https://stately.ai/docs) config —
states, edges, nested substates, `type: 'final'`, and guards joined in from the manifest.
That is a one-way emit for diagrams and for a test oracle: XState's `transition()` is a pure
function, so it can confirm the emitted machine and the published module's own guard agree on every
state/event pair without XState ever leaving devDependencies.

::: warning The emitted machine is not a source
Editing it in a visual editor and reading it back would make that editor a second authoring
surface. Anything checked in belongs behind a `--check` re-emit, so an edit goes red rather
than becoming the truth.
:::

## Adopting one

1. Declare it in a file that imports the entities and the operations — not in `entities.ts`,
   which the operations already import and which would close the loop into a cycle.
2. Replace each hand-written guard with a call naming the **verb** rather than re-deriving
   the set of states that permits it.
3. Export an emitted model so `lint:model` picks it up:

```ts
export const workorderModel = emitModel(workorderEntities, { lifecycles: workorderLifecycles });
```

Adopted: `engine-workorder`, `engine-booking`, `engine-protocol`, `engine-invoicing`,
`demos/manyfold`.

Booking is worth reading as the harder example: seven states, three operations that are
`allow` rather than edges, a state reachable by lapse rather than by transition, and a
transition performed by composition. It needed no addition to the format.

Protocol is the worked example of the section below: it gates content mutation, not just
transitions, and each of its refusals carries its own reason — `content_frozen`,
`wrong_status`, `already_voided`. Routing those through `assertTransition` would flatten
three useful answers into one vaguer one, so it asks the declaration with `transitionFor`
at all seven call sites and keeps its own prose.

One is deliberately not adopted:

- **`engine-absence`** has a machine (`requested → approved | rejected | cancelled`) and no
  entity to hang it on: its registry declares `absence_leave_types` and nothing else, so
  `absence_requests` is not a declared entity. Registering it comes first.

## When the module has a better reason than "invalid transition"

`assertTransition` is the default. Where a module's own refusal says more, ask the
declaration the *legality* question with `transitionFor` and keep your own reason:

```ts
if (!transitionFor(invoicingLifecycles.underlag, underlag.status, 'invoicing/export')) {
  throw conflict('immutable_after_export', `underlag ${underlag.number} is '${underlag.status}' …`);
}
```

The declaration stays load-bearing — it is still the single description of what is legal —
and the caller still hears the invariant that actually stopped them.
