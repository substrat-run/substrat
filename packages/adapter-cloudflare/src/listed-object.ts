/**
 * #3466: a Durable Object with a written RPC surface. Workers RPC exposes every function on a
 * Durable Object's prototype chain, and TypeScript's `private` and `protected` are erased at run
 * time, so a class's internal helpers are RPC to whoever holds its namespace. `listedObject` puts a
 * class behind a prototype holding only the names it is given, each handed to an instance of the
 * class constructed inside it on the same `ctx` and `env`: its storage is the object's storage, its
 * constructor's work runs when the object's does, and a value or an error comes back unchanged.
 *
 * The scope class (`scope-object.ts`) and the directory (`control-plane-object.ts`) both opt in
 * through it; neither is listed by default.
 */
import { DurableObject } from 'cloudflare:workers';

/** Each listed object's inner instance. Not a field: nothing on the object names it. */
const inner = new WeakMap<object, Record<string, unknown>>();

/** `Inner`, behind a prototype holding only `names`. */
export function listedObject<E>(
  Inner: new (ctx: DurableObjectState, env: E) => object,
  names: readonly string[],
): new (ctx: DurableObjectState, env: E) => DurableObject<E> {
  if (names.includes('constructor') || new Set(names).size !== names.length) {
    throw new Error('listedObject: the names are a set of methods, and never the constructor');
  }
  class ListedObject extends DurableObject<E> {
    constructor(ctx: DurableObjectState, env: E) {
      super(ctx, env);
      // Constructed here, once per object, so its constructor's work runs exactly when the
      // object's does, and throws out of this constructor as it would.
      inner.set(this, new Inner(ctx, env) as unknown as Record<string, unknown>);
    }
  }
  for (const name of names) {
    Object.defineProperty(ListedObject.prototype, name, {
      value: function (this: ListedObject, ...args: unknown[]): unknown {
        const target = inner.get(this);
        const fn = target?.[name];
        if (typeof fn !== 'function') throw new TypeError(`listed object: no method '${name}'`);
        return (fn as (...a: unknown[]) => unknown).apply(target, args);
      },
      writable: true,
      configurable: true,
    });
  }
  return ListedObject;
}

/** The names of `T`'s public methods: what `keyof` sees, so never a private, protected or `#private` member. */
export type PublicMethodOf<T> = {
  [K in Extract<keyof T, string>]: [T[K]] extends [never] ? never : T[K] extends (...args: never[]) => unknown ? K : never;
}[Extract<keyof T, string>];

/**
 * Holds when both are `never`: a public method on no list (`Unlisted`), or a listed name that is
 * not a public method (`NotPublic`). Either names the offender in its error.
 */
export type ListedSurfaceIs<Unlisted extends never, NotPublic extends never> = [Unlisted, NotPublic];
