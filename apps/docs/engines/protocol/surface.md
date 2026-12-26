# Operations, functions & permissions

A module has **no endpoints**. It exposes operations (invoked through a scope stub) and
in-scope functions (called by an app inside its own transaction). HTTP, where it exists,
is a generated artifact pointed at by the manifest's `api` field.

This module has a third surface the others don't: it **contributes a guard predicate**.

## Operations

| Operation | Permission | Does |
|---|---|---|
| `protocol/define-template` | `protocol:create` | register a new template version |
| `protocol/list-templates` | `protocol:read` | list registered templates |
| `protocol/instantiate` | `protocol:create` | start an instance on an entity |
| `protocol/fill` | `protocol:fill` | append a response (open checklist instances only) |
| `protocol/bind-document` | `protocol:bind` | bind app content `(ref, hash)` to an open document instance |
| `protocol/request-signatures` | `protocol:request-signature` | freeze and send to named parties for external signature |
| `protocol/cancel-signatures` | `protocol:request-signature` | withdraw an outstanding request set and thaw |
| `protocol/remind-signatures` | `protocol:request-signature` | ask the provider to remind the parties who have not signed (one per instance, at most once a day) |
| `protocol/record-signature` | `protocol:record-signature` | record a signature a provider reported |
| `protocol/decline-signature` | `protocol:record-signature` | record a refusal or an expiry |
| `protocol/sign` | `protocol:sign` | sign in-app; freezes the instance forever |
| `protocol/countersign` | `protocol:countersign` | add a second signature on frozen content |
| `protocol/void` | `protocol:void` | supersede an instance (never deletes) |
| `protocol/get` | `protocol:read` | one instance with responses and signatures |
| `protocol/list-for-entity` | `protocol:read` | every protocol on an `EntityRef` |

## In-scope functions

The most complete composable surface of any module here — every operation has a function
behind it:

```ts
import { instantiateProtocol, requireSigned, PROTOCOL_PERM } from '@substrat-run/engine-protocol';
```

| Function | Notes |
|---|---|
| `defineTemplate(ctx, input)` | register a `(key, version)` |
| `listTemplates(ctx)` | |
| `instantiateProtocol(ctx, input)` | binds to any `EntityRef` |
| `fillProtocol(ctx, input)` | append-only; checklist kind only; throws once frozen |
| `bindDocument(ctx, input)` | document kind only; rebindable while open |
| `requestSignatures(ctx, input)` | **async** — freezes content, opens a request per party |
| `recordSignature(ctx, input)` | **async** — an external signatory, at the provider's time |
| `declineSignature(ctx, input)` | a refusal or expiry; does **not** thaw the instance |
| `cancelSignatureRequests(ctx, input)` | withdraws the set and thaws back to `open` |
| `remindSignatures(ctx, input, { minIntervalMs })` | orders one reminder for the instance's pending parties whose step has begun; moves nothing. `minIntervalMs` is at least an hour and defaults to 24 h |
| `signProtocol(ctx, input)` | **async** — in-app; computes the content hash via Web Crypto |
| `countersignProtocol(ctx, input)` | **async** — recomputes and compares the hash |
| `voidProtocol(ctx, input)` | |
| `getProtocol(ctx, instanceId)` | |
| `listProtocolsForEntity(ctx, entity)` | |
| `protocolContentHash(template, latest, boundHash?)` | **async** — the hash recipe, exported so you can verify independently. Takes no `ctx`: it hashes a template plus the latest responses (or a bound document hash), nothing scope-bound |
| `requireSigned(ctx, entity, templateKey)` | throws unless signed — the completion-guard building block |
| `requireCountersigned(ctx, …)` | the counter-signed equivalent |

There is deliberately **no `requireAllSigned`**. In the request-driven path an instance
reaches `signed` only once every requested party has signed, so "all parties signed" *is*
`requireSigned` — a second predicate would read as though it checked something stronger while
checking the same thing. The multi-party question is answered by the state machine.

None of these check permissions — that is the caller's job.

**What they return is parsed, not asserted.** Every value crossing back out of this module
goes through the schema the module publishes in `src/schemas.ts` — `protocolTemplateRow`,
`protocolInstanceRow`, `protocolResponseRow`, `protocolSignatureRow`,
`protocolSignatureRequestRow`, and the composites the operations answer with (`signResult`,
`requestSignaturesResult`, `protocolDetail`, `protocolSummary`) — the same schema the
matching operation points its `output` at. Module surfaces evolve additively (D-28), but that
rule is held by review; the parse is what makes the failure it prevents *loud*. An app
compiled against 0.3 and running against 0.4, whose row shape moved, used to read a field
that had become `null` and render it — now the read throws at the seam. The reads name their
columns for the same reason: the SELECT list is derived from the row schema (`columnsOf`),
where `SELECT *` would publish whatever the physical table happens to hold.

This module is the sharper case for having the seam at all. A signature attests to a hash
over the stored rows, so a row that quietly changed shape is a row whose hash no longer says
what the signatory was shown — silence there is worse than a throw.
`engines/protocol/src/seam.ts` is one line, `engineSeam('engine-protocol')`; the helpers
themselves live in `@substrat-run/contracts`.

`signProtocol`, `countersignProtocol`, `requestSignatures`, `recordSignature` and
`protocolContentHash` are **async** because Web Crypto is; the rest are synchronous. That `protocolContentHash` is exported at all is the
point of the invariant: the recipe is a contract you can replay, not a black box.

## The guard predicate

```ts
predicates: { 'protocol/all-signed': allSignedPredicate }
```

The module **contributes** the predicate; an app manifest **wires** it. The module
declares no guard of its own — *what is mandatory when* is app policy, and the module
cannot know another module's operations.

This is the only genuinely config-shaped surface in any module. Its config is declared in the
**app's** manifest, kernel-opaque, and parsed by the predicate that owns it:

```ts
export const allSignedGuardConfig = z.object({
  templateKey: z.string().min(1),   // vertical content: 'tillstandsrapport'
  entityType: z.string().min(1),    // what the protocol hangs on: 'workorder'
  entityIdFrom: z.string().min(1),  // input field holding the id: 'orderId'
  countersigned: z.boolean().default(false),
});
```

`entityIdFrom` is the trick worth stealing: it **late-binds into the app's vocabulary**,
so one predicate serves any operation shape without the module ever knowing the app's
words. That's how you parameterise module behaviour without a config bag — see
[Composing](./composing#configuration).

## Permissions

| Key | Description |
|---|---|
| `protocol:create` | Define protocol templates and start protocol instances on entities |
| `protocol:fill` | Record responses on an open checklist protocol (append-only) |
| `protocol:bind` | Bind app-owned document content (ref + hash) to an open document protocol |
| `protocol:request-signature` | Freeze and request signatures from named parties; also cancels a pending set |
| `protocol:record-signature` | Record a signature reported by an external provider |
| `protocol:sign` | Sign in-app — freezes it forever (the technician fills, the arbetsledare signs) |
| `protocol:countersign` | Counter-sign an already-signed protocol — a second signature on the same frozen content |
| `protocol:read` | Read protocol templates, instances, responses, signature requests and signatures |
| `protocol:attach` | Attach a document to an instance — the sealed signed PDF a signing connector lands, or a human upload |
| `protocol:void` | Void (supersede) a protocol — never deletes |

Ten keys for what looks like one workflow, because the separations are the product:
fill ≠ sign is the arbetsledare rule, sign ≠ countersign is the customer at pickup, and
`void` is a supervisory act.

`protocol:attach` is the one key **no operation checks**. The module declares
`attachmentTargets: [{ entityType: 'protocol', readPermission: 'protocol:read',
writePermission: 'protocol:attach' }]`, so the platform's own attachment endpoints check
it — reading an attachment on an instance takes `protocol:read`, landing one takes
`protocol:attach`. Grant it to whatever speaks for the signing connector, and to the roles
allowed to upload a document by hand; it is not implied by `protocol:bind`, which binds a
content *ref and hash* rather than bytes.

`protocol:record-signature` is the odd one and deliberately so: it speaks **for an external
provider**, not for a person, and it is held by **no human role in any demo**. A staff signer
must not be able to assert that some customer signed with BankID. When ingress lands
([#96](https://github.com/substrat-run/substrat/issues/96),
[#97](https://github.com/substrat-run/substrat/issues/97)), granting this key is how a
deployment declares what it trusts to speak for a provider — which is why it belongs in the
permission diff rather than in a config file.

## Entitlement

`entitlementKey: 'protocol'`. Checked per invoke, fails closed. A binary SKU gate, not
configuration.
