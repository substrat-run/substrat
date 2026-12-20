/**
 * The model gate's world for the node suites: the real `ModelBudget` objects over an in-memory
 * storage that yields between every read and write (so calls interleave as they may in an object
 * whose input gate opens), a control plane whose three answers each test sets, and a count of the
 * calls each object took. Each object's alarm is a time the suites read and fire by hand.
 *
 * The control plane reaches the code under test as a script sees a service binding: each method is a
 * remote stub that can be called and nothing else, so `record.bind(...)` asks the plane for a method
 * named `bind`, as it does on workerd. The plane's own spies stay on `plane`.
 */
import { vi } from 'vitest';
import type { ModelBudgetFigure, ModelGateCallsBinding, ModelGateRecordAnswer, ModelGateScope } from '@substrat-run/contracts';
import { ModelBudget } from '../src/model-budget.js';

export const TENANT = `01J${'0'.repeat(22)}A`;
export const SCOPE = `01J${'0'.repeat(22)}B`;
export const APP = 'todo';

/** Two turns of the microtask queue: enough for another call's step to run in between. */
const yieldTurn = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

/** One write the object asked of its storage, and the turn it asked in: writes asked in one turn commit together. */
export interface Write {
  readonly turn: number;
  readonly op: 'put' | 'delete' | 'setAlarm' | 'deleteAlarm';
  readonly keys: readonly string[];
}

/** A Durable Object's key-value storage, in memory, yielding around each operation. */
function storageOver(cells: Map<string, unknown>, writes: Write[], alarm: { at: number | null }) {
  // A turn ends whenever an operation completes: writes asked with no completion between them share one.
  let turn = 0;
  const done = async <T>(value: () => T): Promise<T> => {
    await yieldTurn();
    turn++;
    return value();
  };
  return {
    get: (key: string) => done(() => structuredClone(cells.get(key))),
    put(key: string | Record<string, unknown>, value?: unknown) {
      const entries = typeof key === 'string' ? [[key, value] as const] : Object.entries(key);
      writes.push({ turn, op: 'put', keys: entries.map(([k]) => k) });
      return done(() => {
        for (const [k, v] of entries) cells.set(k, structuredClone(v));
      });
    },
    delete(key: string | string[]) {
      const keys = Array.isArray(key) ? key : [key];
      writes.push({ turn, op: 'delete', keys });
      return done(() => {
        for (const k of keys) cells.delete(k);
        return true;
      });
    },
    getAlarm: () => done(() => alarm.at),
    setAlarm(at: number) {
      writes.push({ turn, op: 'setAlarm', keys: [] });
      return done(() => {
        alarm.at = at;
      });
    },
    deleteAlarm() {
      writes.push({ turn, op: 'deleteAlarm', keys: [] });
      return done(() => {
        alarm.at = null;
      });
    },
    list: (options: { prefix: string; limit?: number }) =>
      done(
        () =>
          new Map(
            [...cells]
              .filter(([k]) => k.startsWith(options.prefix))
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .slice(0, options.limit ?? Number.POSITIVE_INFINITY)
              .map(([k, v]) => [k, structuredClone(v)]),
          ),
      ),
  };
}

/** A method as a service binding's stub holds it: callable, and every property of it another remote name. */
const remote = <A extends unknown[], R>(method: (...args: A) => Promise<R>) =>
  new Proxy((...args: A) => method(...args), {
    get: (_target, name) => () => Promise.reject(new TypeError(`The RPC receiver does not implement the method "${String(name)}".`)),
  });

/** The control plane's answers, as they cross the wire: plain strings where the contracts brand them. */
export interface WorldOptions {
  scope?: () => Promise<unknown>;
  figure?: () => Promise<unknown>;
  record?: (line: unknown, requestId: unknown) => Promise<unknown>;
  /** `MODEL_GATE_DAILY_BYTES`, the exit's default figure. */
  dailyBytes?: string;
}

export function world(options: WorldOptions = {}) {
  /** The ledger behind the default record: one line per request id, as the hosts keep it. */
  const ledger = new Map<string, unknown>();
  const plane = {
    scope: vi.fn<(claim?: unknown) => Promise<unknown>>(options.scope ?? (async (): Promise<ModelGateScope> => ({ ok: true, jurisdiction: 'global', heldUntil: null }))),
    record: vi.fn<(line?: unknown, requestId?: unknown) => Promise<unknown>>(
      options.record ??
        (async (line, requestId): Promise<ModelGateRecordAnswer> => {
          const recorded = !ledger.has(String(requestId));
          ledger.set(String(requestId), line);
          return { ok: true, recorded };
        }),
    ),
    budget: vi.fn<(tenantId?: unknown, app?: unknown) => Promise<unknown>>(
      options.figure ?? (async (): Promise<ModelBudgetFigure> => ({ standingBytes: null, raise: null })),
    ),
  };
  const binding = { scope: remote(plane.scope), record: remote(plane.record), budget: remote(plane.budget) };
  const env = {
    MODEL_GATE_CALLS: binding as unknown as ModelGateCallsBinding,
    ...(options.dailyBytes !== undefined ? { MODEL_GATE_DAILY_BYTES: options.dailyBytes } : {}),
  };
  const cells = new Map<string, Map<string, unknown>>();
  const writes = new Map<string, Write[]>();
  const alarms = new Map<string, { at: number | null }>();
  const objects = new Map<string, ModelBudget>();
  /** What the objects left running after their answer (`state.waitUntil`). */
  const background: Promise<unknown>[] = [];
  const calls: { name: string; path: string }[] = [];
  const ns = {
    idFromName: (name: string) => name,
    get: (name: string) => {
      let o = objects.get(name);
      if (!o) {
        const own = new Map<string, unknown>();
        const log: Write[] = [];
        const alarm: { at: number | null } = { at: null };
        cells.set(name, own);
        writes.set(name, log);
        alarms.set(name, alarm);
        const state = { storage: storageOver(own, log, alarm), waitUntil: (work: Promise<unknown>) => background.push(work) };
        o = new ModelBudget(state as unknown as DurableObjectState, env);
        objects.set(name, o);
      }
      const obj = o;
      return {
        fetch: (url: string, init: RequestInit) => {
          calls.push({ name, path: new URL(url).pathname });
          return obj.fetch(new Request(url, init));
        },
      };
    },
  };
  const own = (name: string) => {
    if (!cells.has(name)) ns.get(name);
    return cells.get(name)!;
  };
  return {
    env,
    plane,
    ledger,
    ns: ns as unknown as DurableObjectNamespace,
    /** What one `(tenant, app)`'s object holds under `key`. */
    cell: (key: string, name = `${TENANT}/${APP}`) => cells.get(name)?.get(key),
    /** Set what one `(tenant, app)`'s object holds under `key`. */
    setCell: (key: string, value: unknown, name = `${TENANT}/${APP}`) => own(name).set(key, value),
    /** The keys one `(tenant, app)`'s object holds under `prefix`. */
    keys: (prefix: string, name = `${TENANT}/${APP}`) => [...(cells.get(name)?.keys() ?? [])].filter((k) => k.startsWith(prefix)),
    /** The writes one `(tenant, app)`'s object asked of its storage, in order. */
    writes: (name = `${TENANT}/${APP}`) => writes.get(name) ?? [],
    /** When one `(tenant, app)`'s object's alarm is set for, or null. */
    alarmAt: (name = `${TENANT}/${APP}`) => alarms.get(name)?.at ?? null,
    /** Fire one `(tenant, app)`'s object's alarm, as the runtime does once its time has come. */
    fireAlarm: async (name = `${TENANT}/${APP}`) => {
      alarms.get(name)!.at = null;
      await objects.get(name)!.alarm();
    },
    /** Wait for what the objects left running after their answers. */
    drain: async () => {
      while (background.length > 0) await background.shift();
    },
    calls,
  };
}
