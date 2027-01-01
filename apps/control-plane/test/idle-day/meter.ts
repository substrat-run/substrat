/**
 * The counters of the idle day (`idle-day.test.ts`): counts only, never time.
 *
 * - **Objects**: every statement's own cursor (`rowsRead`, `rowsWritten`), each key a key-value read, write
 *   or delete names, and one row written per `setAlarm`, attributed to the Durable Object class that did it.
 * - **Calls**: every method called on a binding that is not a Durable Object namespace (R2, KV, D1, Analytics
 *   Engine, a service), and every request through the global `fetch`.
 *
 * A storage does not say whose it is, so each class's methods are wrapped to note it: an object is only
 * ever woken by a method call. Rows its constructor touched are attributed when that call arrives.
 *
 * The shared `rows-written.ts` (adapter-cloudflare's tests) tells objects apart by the tables they hold;
 * this one by class, and it counts key-value reads and alarms too.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** The object whose code is running, so a method it calls on itself is told from a call made to it. */
const inside = new AsyncLocalStorage<DurableObjectState>();

/** The objects whose constructor is done, of the classes that say so: the ones calls are counted for. */
export const built = new WeakSet<DurableObjectState>();

const statementOf = (query: string): string => query.replace(/\s+/g, ' ').trim();
export interface Tally {
  read: number;
  written: number;
  alarms: number;
  wakes: number;
}

interface Owner {
  owner: string;
  id: DurableObjectId;
}

interface Op {
  target: object;
  statement: string;
  cursor?: { rowsRead: number; rowsWritten: number };
  read: number;
  written: number;
}

type AnyFn = (this: unknown, ...args: unknown[]) => unknown;

export class Meter {
  readonly objects = new Map<string, Tally>();
  readonly calls = new Map<string, number>();
  /** Calls made to one of the app's own objects from outside it, its alarm among them: what Cloudflare bills as requests. */
  readonly requests = new Map<string, number>();
  /** `owner statement` → rows, for naming what a number that moved is made of. */
  readonly statements = new Map<string, { read: number; written: number }>();
  /** Every object that has touched its storage and may still be in memory, with when it last did. */
  readonly live = new Map<string, Owner & { at: number }>();
  /** Every alarm now set, by object, whether or not it is being counted. */
  readonly pendingAlarms = new Map<string, Owner & { at: number }>();
  counting = false;

  #owners = new WeakMap<object, Owner>();
  #ops: Op[] = [];
  #alarmOps: { target: object; at: number | null }[] = [];
  /** Objects that did something since the last `endInstant`. */
  #woken = new Map<string, string>();
  #patched = new WeakSet<object>();
  #unpatch: (() => void)[] = [];

  tally(owner: string): Tally {
    let t = this.objects.get(owner);
    if (!t) this.objects.set(owner, (t = { read: 0, written: 0, alarms: 0, wakes: 0 }));
    return t;
  }

  /** Forget what was counted, not what is set or loaded. */
  clear(): void {
    for (const counted of [this.objects, this.calls, this.requests, this.statements]) counted.clear();
  }

  #request(owner: string): void {
    if (this.counting) this.requests.set(owner, (this.requests.get(owner) ?? 0) + 1);
  }

  call(name: string): void {
    if (this.counting) this.calls.set(name, (this.calls.get(name) ?? 0) + 1);
  }

  #replace(target: object, name: string, wrap: (original: AnyFn) => AnyFn): void {
    const holder = target as Record<string, AnyFn>;
    const original = holder[name];
    if (typeof original !== 'function') throw new Error(`idle day: nothing to count at ${name}; workerd changed shape`);
    holder[name] = wrap(original);
    this.#unpatch.push(() => {
      holder[name] = original;
    });
  }

  /** Count every object's storage. `sample` is any live storage: all share these prototypes. */
  patchStorage(sample: DurableObjectStorage): void {
    const meter = this;
    const op = (target: object, statement: string, read: number, written: number, cursor?: Op['cursor']) => {
      meter.#ops.push({ target, statement, read, written, ...(cursor ? { cursor } : {}) });
    };
    const keysOf = (first: unknown) =>
      typeof first === 'string' ? 1 : Array.isArray(first) ? first.length : Object.keys((first as object) ?? {}).length;

    this.#replace(Object.getPrototypeOf(sample.sql) as object, 'exec', (exec) => function (this: unknown, ...args) {
      const cursor = exec.apply(this, args) as NonNullable<Op['cursor']>;
      op(this as object, statementOf(String(args[0])), 0, 0, cursor);
      return cursor;
    });

    const storage = Object.getPrototypeOf(sample) as object;
    this.#replace(storage, 'get', (get) => function (this: unknown, ...args) {
      op(this as object, 'storage.get', keysOf(args[0]), 0);
      return get.apply(this, args);
    });
    this.#replace(storage, 'list', (list) => function (this: unknown, ...args) {
      const self = this as object;
      return (list.apply(this, args) as Promise<Map<string, unknown>>).then((found) => {
        op(self, 'storage.list', found.size, 0);
        return found;
      });
    });
    this.#replace(storage, 'put', (put) => function (this: unknown, ...args) {
      op(this as object, 'storage.put', 0, keysOf(args[0]));
      return put.apply(this, args);
    });
    this.#replace(storage, 'delete', (del) => function (this: unknown, ...args) {
      const self = this as object;
      return (del.apply(this, args) as Promise<boolean | number>).then((gone) => {
        op(self, 'storage.delete', 0, Number(gone));
        return gone;
      });
    });
    this.#replace(storage, 'setAlarm', (setAlarm) => function (this: unknown, when, ...rest) {
      // A time already past means "at once". The clock here is faked ahead of the real one, so it is set
      // to the simulated now: left as it was, workerd would run it by itself, out of the suite's order.
      const at = Math.max(Number(when instanceof Date ? when.getTime() : when), Date.now());
      op(this as object, 'storage.setAlarm', 0, 1);
      meter.#alarmOps.push({ target: this as object, at });
      return setAlarm.call(this, at, ...rest);
    });
    this.#replace(storage, 'deleteAlarm', (deleteAlarm) => function (this: unknown, ...args) {
      meter.#alarmOps.push({ target: this as object, at: null });
      return deleteAlarm.apply(this, args);
    });

    // The synchronous key-value API writes the same table, through its own object.
    const kv = Object.getPrototypeOf(sample.kv) as object;
    this.#replace(kv, 'get', (get) => function (this: unknown, ...args) {
      op(this as object, 'storage.kv.get', 1, 0);
      return get.apply(this, args);
    });
    this.#replace(kv, 'list', (list) => function (this: unknown, ...args) {
      const self = this as object;
      const rows = list.apply(this, args) as Iterable<unknown>;
      // A list that finds nothing is one read, as a `get` that finds nothing is.
      return (function* () {
        let found = 0;
        for (const row of rows) {
          found += 1;
          op(self, 'storage.kv.list', 1, 0);
          yield row;
        }
        if (found === 0) op(self, 'storage.kv.list', 1, 0);
      })();
    });
    for (const name of ['put', 'delete'] as const) {
      this.#replace(kv, name, (original) => function (this: unknown, ...args) {
        op(this as object, `storage.kv.${name}`, 0, 1);
        return original.apply(this, args);
      });
    }
  }

  /** Note whose storage a call runs on, on every method of `cls` below the runtime's `base`. */
  patchClass(cls: { prototype: object }, label: (constructor: unknown, id: DurableObjectId) => string, base: object): void {
    const meter = this;
    for (let proto: object | null = cls.prototype; proto && proto !== base; proto = Object.getPrototypeOf(proto) as object | null) {
      if (this.#patched.has(proto)) continue;
      this.#patched.add(proto);
      for (const name of Object.getOwnPropertyNames(proto)) {
        const descriptor = Object.getOwnPropertyDescriptor(proto, name)!;
        if (name === 'constructor' || typeof descriptor.value !== 'function') continue;
        this.#replace(proto, name, (original) => function (this: unknown, ...args) {
          const ctx = (this as { ctx?: DurableObjectState }).ctx;
          if (ctx?.storage) {
            const owner = label((this as object).constructor, ctx.id);
            meter.own(ctx, owner);
            if (meter.counting) meter.#woken.set(`${owner} ${ctx.id}`, owner);
            if (built.has(ctx) && inside.getStore() !== ctx) {
              meter.#request(owner);
              return inside.run(ctx, () => original.apply(this, args));
            }
          }
          return original.apply(this, args);
        });
      }
    }
  }

  /** The object behind `ctx` did what the next operations say: for a storage no wrapped method names. */
  own(ctx: DurableObjectState, owner: string): void {
    for (const target of [ctx.storage, ctx.storage.sql, ctx.storage.kv]) this.#owners.set(target, { owner, id: ctx.id });
  }

  /** What another isolate's meter counted for `owner` during one call, which is a wake in itself. */
  add(owner: string, id: DurableObjectId, statements: Iterable<[string, { read: number; written: number }]>): void {
    if (!this.counting) return;
    this.#woken.set(`${owner} ${id}`, owner);
    this.#request(owner);
    for (const [statement, { read, written }] of statements) this.#count(owner, statement, read, written);
  }

  #count(owner: string, statement: string, read: number, written: number): void {
    const t = this.tally(owner);
    t.read += read;
    t.written += written;
    const key = `${owner}: ${statement}`;
    const s = this.statements.get(key) ?? this.statements.set(key, { read: 0, written: 0 }).get(key)!;
    s.read += read;
    s.written += written;
  }

  /** An alarm is about to be run: the runtime clears it before the handler, which may set the next. */
  firing(key: string, owner: string): void {
    this.pendingAlarms.delete(key);
    if (this.counting) this.tally(owner).alarms += 1;
  }

  /** Attribute what was done since the last call, and apply the alarms it set or cleared. */
  settle(): void {
    const ownerOf = (target: object): Owner => {
      const who = this.#owners.get(target);
      if (!who) throw new Error('idle day: storage was used by an object no wrapped method named; the meter cannot attribute it');
      return who;
    };
    for (const { target, at } of this.#alarmOps.splice(0)) {
      const who = ownerOf(target);
      const key = `${who.owner} ${who.id}`;
      if (at === null) this.pendingAlarms.delete(key);
      else this.pendingAlarms.set(key, { ...who, at });
    }
    for (const { target, statement, cursor, read, written } of this.#ops.splice(0)) {
      const { owner, id } = ownerOf(target);
      this.live.set(`${owner} ${id}`, { owner, id, at: Date.now() });
      if (!this.counting) continue;
      this.#woken.set(`${owner} ${id}`, owner);
      this.#count(owner, statement, read + (cursor?.rowsRead ?? 0), written + (cursor?.rowsWritten ?? 0));
    }
  }

  /** The simulated instant is over: every object that did anything during it woke once. */
  endInstant(): void {
    this.settle();
    for (const owner of this.#woken.values()) this.tally(owner).wakes += 1;
    this.#woken.clear();
  }

  /**
   * A binding, counted by method. D1 is counted by statement run and batch, not by prepare.
   * `name` is what the calls are listed under.
   */
  binding<T extends object>(name: string, real: T): T {
    const meter = this;
    const statement = (stmt: object): object =>
      new Proxy(stmt, {
        get(target, prop) {
          const value = Reflect.get(target, prop) as unknown;
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            if (prop !== 'bind') meter.call(`${name}.${String(prop)}`);
            const out = (value as AnyFn).apply(target, args);
            return prop === 'bind' ? statement(out as object) : out;
          };
        },
      });
    return new Proxy(real, {
      get(target, prop) {
        const value = Reflect.get(target, prop) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (prop === 'prepare') return statement((target as unknown as D1Database).prepare(args[0] as string));
          meter.call(`${name}.${String(prop)}`);
          // Called on the target, never applied: a binding's method refuses another receiver.
          return (target as unknown as Record<string | symbol, AnyFn>)[prop]!(...args);
        };
      },
    });
  }

  restore(): void {
    for (const undo of this.#unpatch.splice(0).reverse()) undo();
  }
}
