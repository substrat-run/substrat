/**
 * The handler map a module registers, joined to its declaration by a type (#1835).
 *
 * `ModuleRegistration.operations` used to be a `Record<string, OperationHandler<never, unknown>>`,
 * which accepts any handler under any name, and the schemas the host parses with were a second
 * field nothing tied to it. What held the two to the module's declared operations was a text
 * rule looking for a `satisfies` clause — and a `satisfies` is invisible to every test, so
 * deleting one compiled and passed exactly like keeping it (#959).
 *
 * Now the field takes `BoundOperations` — the handlers and the maps derived from their
 * declaration, as one value — which only two functions produce:
 *
 * - `operationsFor(declaration)(handlers)` — the handlers are held EXACTLY to the declaration
 *   (a missing, extra, mistyped or cast entry is a compile error), and the input schemas, the
 *   concurrency map and the idempotency opt-outs come from the same object, so "the same
 *   declaration" holds by construction rather than by a reviewer comparing two identifiers.
 * - `undeclaredOperations(reason, handlers)` — the exception, for a module that declares no
 *   operation surface at all, and it has to say why.
 *
 * A plain object literal no longer compiles, which is the point: binding a declared module by
 * hand is not a shape that can be written by accident. What the type cannot see is an `as`
 * applied to the whole map, since `never` and `any` are assignable to anything; boundary-lint
 * **R11** refuses that at the registration.
 *
 * The brand is an ES-private field, so it holds at run time as well: both adapters refuse an
 * `operations` value the binder did not make (`assertBoundOperations`).
 */
import {
  declaredOperationInputs,
  declaredSurfaceOf,
  derivationPlanOf,
  operationConcurrencyOf,
  operationChecksOf,
  operationIdempotencyOptOutsOf,
  operationQueriesOf,
  operationImpersonationRefusalsOf,
  operationInputsOf,
  type DeclaredOperationSurface,
  type DerivedKeys,
  type OperationCheck,
  type OperationImpl,
} from '@substrat-run/contracts';
import { derivedCheck, derivedHandler, sharesAnswer } from './derived-handlers.js';
import type { OperationContext, OperationHandler } from './scope-host.js';

/** name → handler, as the host reads it. */
export type HandlerMap = Readonly<Record<string, OperationHandler<never, unknown>>>;

/** The derived maps, as the constructor takes them. */
interface DerivedMaps {
  readonly inputs?: Readonly<Record<string, { parse(value: unknown): unknown }>>;
  readonly concurrency?: Readonly<Record<string, { entity: string; idFrom: string }>>;
  readonly idempotencyOptOuts?: readonly string[];
  readonly impersonationRefused?: readonly string[];
  readonly queries?: readonly string[];
  /** #2387: the operations the host holds to a `ctx.check` — see {@link checkHeldOperationsOf}. */
  readonly checkHeld?: readonly string[];
  readonly checks?: Readonly<Record<string, OperationCheck>>;
  /** #3651: the declaration itself, for the tools that render it — see {@link operationDeclarationOf}. */
  readonly declaration?: Readonly<Record<string, object>>;
}

/**
 * The key to the constructor. Module-private to the kernel: `operationsFor`,
 * `undeclaredOperations` and the test seam in `./testing` hold it, and nothing a module can
 * import does. Exported from this file only so `testing.ts` can reach it — never from the index.
 */
export const MINT: unique symbol = Symbol('BoundOperations.mint');

/**
 * The run-time mark, a REGISTERED symbol held as a non-enumerable own property. Registered, so a
 * second copy of the kernel in one process — a bundle that resolved two, or a test that reset its
 * module graph — recognises the binder's value; non-enumerable, so a spread, `Object.assign` or a
 * structured clone leaves it behind, exactly as they leave the `#bound` field behind at compile time.
 */
const BRAND = Symbol.for('substrat.kernel.boundOperations');

/**
 * #2387: where a bound value keeps the operations the host holds to a check. Registered and
 * non-enumerable for the reasons `BRAND` is: a second copy of the kernel reads it, and a copy of
 * the value leaves it behind (and is refused at registration anyway).
 */
const CHECK_HELD = Symbol.for('substrat.kernel.checkHeld');

/**
 * #3651: where a bound value keeps the declaration it was bound from, for the build tools that render
 * it (the generated AsyncAPI contract reads each emitted payload off it). Registered and
 * non-enumerable for the reasons `BRAND` is. The host never reads it, and it is a reference rather
 * than anything derived, so binding costs nothing more at module load.
 */
const DECLARATION = Symbol.for('substrat.kernel.operationDeclaration');

/**
 * Everything a module hands the host about its operations, in one value only `operationsFor` and
 * `undeclaredOperations` produce — never written by hand.
 *
 * The handlers and the three maps derived from their declaration travel together, so a
 * registration cannot carry one without the others or pair a handler map with another
 * declaration's schemas. `H` keeps each handler's own type, so a module can still call one.
 *
 * **A class with an ES-private brand, so a copy is not one** (#2155 review). A symbol-keyed brand
 * survives an object spread, so `{ ...bound, inputs: undefined }` type-checked as the bound value
 * with its schemas gone. A `#private` field is nominal to TypeScript and absent from any copy, so
 * that spread does not compile. At run time the adapters ask for `BRAND` instead, which a spread,
 * `Object.assign` or a literal does not carry either, so they refuse such a copy at registration
 * too. (The field cannot be the run-time check: it is private to one copy of this class, and a
 * process can hold two — a test that resets its modules does, and #2155's suite found one.)
 */
export class BoundOperations<H = HandlerMap> {
  readonly #bound = true;
  /** name → handler. */
  readonly handlers: H & HandlerMap;
  /**
   * name → the schema the host parses an invocation's input against, before the guards and the
   * handler (#893). The map `operationInputsOf` returned, as returned: it also carries the
   * declared surface the host derives its trash refusal from (#119). Absent for a module that
   * declares no operations, where nothing is parsed.
   */
  readonly inputs?: Readonly<Record<string, { parse(value: unknown): unknown }>>;
  /** name → the entity whose version an `If-Match` on that operation is compared against (#129). */
  readonly concurrency?: Readonly<Record<string, { entity: string; idFrom: string }>>;
  /** The operations that declared `idempotency: false`, and so refuse an `Idempotency-Key` (#116). */
  readonly idempotencyOptOuts?: readonly string[];
  /** The operations that declared `impersonation: 'refused'`, which no impersonation session may invoke (#2821). */
  readonly impersonationRefused?: readonly string[];
  /** The operations declared to only read, which another app may call synchronously as itself (D-90). */
  readonly queries?: readonly string[];
  /**
   * name → the check each operation declares (#2384), read by the permission checkpoint so
   * `PERMISSIONS.md` names the key each operation checks. Empty for `undeclaredOperations`, whose
   * handlers check in code with nothing declared; absent only on a value an older kernel bound.
   * The host does not read it: each handler still makes its own check. Tools read it as a
   * contract — its shape is `OperationCheck`, and like an engine's event payload it only grows.
   */
  readonly checks?: Readonly<Record<string, OperationCheck>>;

  constructor(mint: typeof MINT, handlers: H & HandlerMap, derived: DerivedMaps = {}) {
    if (mint !== MINT) {
      throw new Error('BoundOperations: made by operationsFor or undeclaredOperations, never constructed directly');
    }
    Object.defineProperty(this, BRAND, { value: true });
    Object.defineProperty(this, CHECK_HELD, { value: Object.freeze([...(derived.checkHeld ?? [])]) });
    if (derived.declaration !== undefined) Object.defineProperty(this, DECLARATION, { value: derived.declaration });
    // Frozen, all the way to what the adapters read (#2155 review): `readonly` does not stop
    // `Object.assign(bound, { inputs: undefined })`, and an edit in place keeps the brand, so the
    // value would register with its schemas gone or a handler added that nothing parses for.
    // Frozen, each of those throws at module load — ES modules are strict.
    this.handlers = Object.freeze({ ...handlers });
    // In place, not copied: the map `operationInputsOf` returned is the key its declared surface
    // is recorded under (#119), and it arrives frozen already. A test seam's map gets the same.
    if (derived.inputs !== undefined) this.inputs = Object.freeze(derived.inputs);
    if (derived.concurrency !== undefined) {
      this.concurrency = Object.freeze(
        Object.fromEntries(Object.entries(derived.concurrency).map(([name, at]) => [name, Object.freeze({ ...at })])),
      );
    }
    if (derived.idempotencyOptOuts !== undefined) this.idempotencyOptOuts = Object.freeze([...derived.idempotencyOptOuts]);
    if (derived.impersonationRefused !== undefined) {
      this.impersonationRefused = Object.freeze([...derived.impersonationRefused]);
    }
    if (derived.queries !== undefined) this.queries = Object.freeze([...derived.queries]);
    if (derived.checks !== undefined) this.checks = deepFreeze(derived.checks);
    Object.freeze(this);
  }

  /** Was this value made by the binder — not a copy, a spread or a literal shaped like one? */
  static is(value: unknown): value is BoundOperations {
    return typeof value === 'object' && value !== null && Object.prototype.hasOwnProperty.call(value, BRAND);
  }
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

/**
 * The adapters' registration check: a module's `operations` is a value the binder made, or the
 * module does not register. A copy has no brand; nor does one made by a second copy of the kernel,
 * which is the same refusal for the same reason — its maps are not the ones this host can trust.
 */
export function assertBoundOperations(moduleId: string, operations: unknown): asserts operations is BoundOperations | undefined {
  if (operations === undefined || BoundOperations.is(operations)) return;
  throw new Error(
    `${moduleId}: \`operations\` is not a value operationsFor or undeclaredOperations made — a copy, a spread ` +
      'or a literal shaped like one carries maps nothing bound to the handlers (or the module was built ' +
      'against a second copy of @substrat-run/kernel).\n  Remedy: `...operationsFor(ops)({ … })`, as returned.',
  );
}

type IsAny<T> = 0 extends 1 & T ? true : false;

/** Does this function type take or return `any` anywhere a handler's contract lives? */
type TypedLoosely<F> = F extends (...args: infer P) => infer R
  ? true extends IsAny<R> | IsAny<Awaited<R>> | { [I in keyof P]: IsAny<P[I]> }[number]
    ? true
    : false
  : false;

/**
 * The keys whose handler type was erased at the map: an entry cast `as never` or `as any`, or one
 * whose parameters or return are `any` — `addOp as (...a: any[]) => any`, or an untyped
 * `(c: any, i: any) => i`, which `OperationImpl` accepts because `any` fits every slot.
 */
type ErasedKeys<H> = {
  [K in keyof H]-?: IsAny<H[K]> extends true
    ? K
    : [H[K]] extends [never]
      ? K
      : TypedLoosely<H[K]> extends true
        ? K
        : never;
}[keyof H];

/**
 * What the handler map must also be, beyond `OperationImpl`: no key the declaration does not
 * name, and no entry whose type was erased. An erased entry is assignable to any slot, so it
 * cannot be refused AT the slot; it is refused by demanding a property the literal does not have.
 */
type Exact<Ops, H> = { readonly [K in Exclude<keyof H, keyof Ops>]: never } & ([ErasedKeys<H>] extends [never]
  ? unknown
  : { readonly 'a handler type was erased with a cast': ErasedKeys<H> });

/**
 * Bind a module's handlers to its declared operations.
 *
 * ```ts
 * export const todoModule: ModuleRegistration = {
 *   manifest: todoManifest,
 *   migrations: todoMigrations,
 *   ...operationsFor(todoOperations)({
 *     'todo/add': addOp,
 *     …
 *   }),
 * };
 * ```
 *
 * Curried, like `consumersFor`, so the declaration is inferred before the handlers are checked
 * against it.
 */
export function operationsFor<const Ops extends Record<string, object>>(declaration: Ops) {
  return <const H extends OperationImpl<Ops, OperationContext>>(
    handlers: H & Exact<Omit<Ops, DerivedKeys<Ops>>, H>,
  ): { operations: BoundOperations<H> } => ({
    operations: new BoundOperations<H>(MINT, withDerivedHandlers(declaration, handlers), {
      inputs: operationInputsOf(declaration),
      concurrency: operationConcurrencyOf(declaration),
      idempotencyOptOuts: operationIdempotencyOptOutsOf(declaration),
      impersonationRefused: operationImpersonationRefusalsOf(declaration),
      queries: operationQueriesOf(declaration),
      checkHeld: checkHeldOf(declaration),
      checks: operationChecksOf(declaration),
      declaration,
    }),
  });
}

/**
 * The declaration a bound value was bound from (#3651), or `undefined` for one with none:
 * `undeclaredOperations`, the test seam, or a value an older kernel bound. Read by the tool that
 * renders the generated AsyncAPI contract, which converts each operation's `emits` payload with the
 * same function `model.json`'s exported payloads come from.
 */
export function operationDeclarationOf(operations: unknown): Readonly<Record<string, object>> | undefined {
  if (!BoundOperations.is(operations)) return undefined;
  const declaration = (operations as unknown as Record<symbol, unknown>)[DECLARATION];
  return typeof declaration === 'object' && declaration !== null ? (declaration as Readonly<Record<string, object>>) : undefined;
}

/**
 * #4361 row 7 (RFC live-client §8, "one run for many readers"): name → the declared check of each read
 * whose answer depends on the person only through that check: a derived `get` or `list`
 * (`sharesAnswer`). A host may run such a read once for everyone it admits and the check alone for
 * each person, provided no guard is declared before it, since a guard may look at who asks. Empty for
 * a bound value with no declaration: an authored handler may look at who asks, so it runs per person.
 */
export function sharedReadChecksOf(
  operations: BoundOperations | undefined,
): ReadonlyMap<string, (ctx: OperationContext, input: unknown) => Promise<void>> {
  const out = new Map<string, (ctx: OperationContext, input: unknown) => Promise<void>>();
  const declaration = operationDeclarationOf(operations);
  if (declaration === undefined) return out;
  for (const [name, op] of Object.entries(declaration)) {
    if ((op as { derive?: unknown }).derive === undefined) continue;
    const plan = derivationPlanOf(op);
    if (plan === undefined || !sharesAnswer(plan)) continue;
    const check = derivedCheck(plan);
    out.set(name, (ctx, input) => check(ctx, input as Record<string, unknown> | undefined));
  }
  return out;
}

/**
 * #2387: the operations a declaration holds to a `ctx.check` — those that DECLARE a `permission`
 * and whose handler is authored. A declared key is a promise that the handler asks for it.
 *
 * Everything else is left out, and each for a reason the declaration states:
 *
 * - `derive` — the kernel wrote the handler, its check included.
 * - `narrows` — a walk that checks row by row, so an empty result asks nothing and is right to.
 *   `narrows.unchecked` is the one way to declare an operation that checks nothing at all, and it
 *   is a `narrows`, so it is left out here too.
 */
function checkHeldOf(declaration: Readonly<Record<string, object>>): string[] {
  return Object.entries(declaration)
    .filter(([, op]) => {
      const decl = op as { derive?: unknown; permission?: unknown };
      return decl.permission !== undefined && decl.derive === undefined;
    })
    .map(([name]) => name);
}

/**
 * The operations of a bound value the host holds to a check (#2387). Empty for
 * `undeclaredOperations` and the test seam: with no declaration, there is no key it promised.
 *
 * Fails CLOSED: a bound value that does not say — one a copy of the kernel from before #2387 made
 * — holds every operation it binds, so not knowing records a line rather than hiding one.
 */
export function checkHeldOperationsOf(operations: BoundOperations | undefined): ReadonlySet<string> {
  if (operations === undefined) return new Set();
  const held = (operations as unknown as Record<symbol, unknown>)[CHECK_HELD];
  return new Set(Array.isArray(held) ? (held as string[]) : Object.keys(operations.handlers));
}

/**
 * The authored handlers, plus one written from each `derive` declaration's plan (#1773).
 *
 * The type already leaves a derived key out of the map it accepts; this is the runtime half, for
 * the map that reached here through a cast. A handler handed to a derived operation is refused
 * rather than preferred, since a hand-written one standing in silently for the derived one is the
 * restatement `derive` exists to remove.
 */
function withDerivedHandlers<H>(declaration: Readonly<Record<string, object>>, handlers: H): H & HandlerMap {
  const out: Record<string, OperationHandler<never, unknown>> = { ...(handlers as HandlerMap) };
  for (const [name, op] of Object.entries(declaration)) {
    if ((op as { derive?: unknown }).derive === undefined) continue;
    if (Object.hasOwn(out, name)) {
      throw new Error(
        `operationsFor: '${name}' is derived (\`derive\`) and must not be handed a handler — delete it, ` +
          'or declare `authored` in place of `derive`',
      );
    }
    const plan = derivationPlanOf(op);
    if (plan === undefined) {
      throw new Error(
        `operationsFor: '${name}' declares \`derive\`, but its declaration did not pass through ` +
          '`defineOperations`, which is what decides whether it is derivable',
      );
    }
    out[name] = derivedHandler(plan);
  }
  // The authored handlers keep their types; the derived ones are keys `H` never named.
  return out as H & HandlerMap;
}

/**
 * The declared exception: a module whose operations have no declaration to bind to, so the
 * host parses nothing for them. The reason is required, and is what a reviewer reads.
 */
export function undeclaredOperations(reason: string, handlers: HandlerMap): { operations: BoundOperations } {
  if (reason.trim() === '') throw new Error('undeclaredOperations: give the reason this module declares no operations');
  return { operations: new BoundOperations(MINT, handlers, { checks: {} }) };
}

/**
 * Track B (scope-facets.md §9): what a host's registration reads off a bound value, as data. The
 * handlers, the input schemas and the declaration's code stay behind; what is kept is which
 * operations there are, which take an input, the surface the inputs carried (#119), the maps derived
 * from the declaration, and the job each operation waits for (D-90). `null` for a module that binds
 * no operations. Read by `moduleDeclarationOf`, written back by {@link declaredOperations}.
 */
export interface BoundOperationFacts {
  readonly names: readonly string[];
  /** The operations with an entry in `inputs`, or `null` where the value carries no inputs map. */
  readonly withInput: readonly string[] | null;
  readonly surface: DeclaredOperationSurface | null;
  readonly concurrency: Readonly<Record<string, { readonly entity: string; readonly idFrom: string }>> | null;
  readonly idempotencyOptOuts: readonly string[] | null;
  readonly impersonationRefused: readonly string[] | null;
  readonly queries: readonly string[] | null;
  readonly checks: Readonly<Record<string, OperationCheck>> | null;
  readonly checkHeld: readonly string[];
  /** name → the process it waits for, or `null` where the value carries no declaration. */
  readonly waits: Readonly<Record<string, string>> | null;
}

/** The facts of `operations` ({@link BoundOperationFacts}); `null` for a module that binds none. */
export function boundOperationFactsOf(moduleId: string, operations: unknown): BoundOperationFacts | null {
  assertBoundOperations(moduleId, operations);
  if (operations === undefined) return null;
  const declaration = operationDeclarationOf(operations);
  const surface = declaredSurfaceOf(operations.inputs);
  return {
    names: Object.keys(operations.handlers),
    withInput: operations.inputs === undefined ? null : Object.keys(operations.inputs),
    surface: surface === undefined ? null : { operations: [...surface.operations], targets: { ...surface.targets } },
    concurrency: operations.concurrency ?? null,
    idempotencyOptOuts: operations.idempotencyOptOuts ?? null,
    impersonationRefused: operations.impersonationRefused ?? null,
    queries: operations.queries ?? null,
    checks: operations.checks ?? null,
    checkHeld: [...checkHeldOperationsOf(operations)],
    waits: declaration === undefined
      ? null
      : Object.fromEntries(
        Object.entries(declaration).flatMap(([name, op]) => {
          const job = (op as { waits?: { job?: unknown } }).waits?.job;
          return typeof job === 'string' ? [[name, job]] : [];
        }),
      ),
  };
}

/**
 * A bound value made from {@link BoundOperationFacts}, for a host that holds a module's declaration and
 * not its code (Track B, scope-facets.md §9): the script of an app whose scopes run as facets, which
 * registers every module and runs none of their handlers. It carries what the facts carry, and every
 * handler and every input refuses with `refusal(name)`, so a host that did run one would fail loudly
 * rather than act without the module's code.
 */
export function declaredOperations(facts: BoundOperationFacts, refusal: (name: string) => string): BoundOperations {
  const handlers: Record<string, OperationHandler<never, unknown>> = {};
  for (const name of facts.names) {
    handlers[name] = () => {
      throw new Error(refusal(name));
    };
  }
  return new BoundOperations(MINT, handlers, {
    ...(facts.withInput === null ? {} : { inputs: declaredOperationInputs(facts.surface ?? undefined, facts.withInput, refusal) }),
    ...(facts.concurrency === null ? {} : { concurrency: facts.concurrency }),
    ...(facts.idempotencyOptOuts === null ? {} : { idempotencyOptOuts: facts.idempotencyOptOuts }),
    ...(facts.impersonationRefused === null ? {} : { impersonationRefused: facts.impersonationRefused }),
    ...(facts.queries === null ? {} : { queries: facts.queries }),
    ...(facts.checks === null ? {} : { checks: facts.checks }),
    checkHeld: facts.checkHeld,
    // Only what a host reads off the declaration: the job each operation waits for (D-90).
    ...(facts.waits === null
      ? {}
      : { declaration: Object.fromEntries(Object.entries(facts.waits).map(([name, job]) => [name, { waits: { job } }])) }),
  });
}

