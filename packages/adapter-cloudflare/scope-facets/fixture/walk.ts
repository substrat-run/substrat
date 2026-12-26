/**
 * What a bundle running in an app's facet can reach, found by walking from every root it holds: its
 * env, its context, the ambient `env` and `exports` of `cloudflare:workers`, `globalThis`, the handles it
 * was given, and the network. The walk has no depth limit, visits each object once, and reads own and
 * inherited string and symbol keys and the entries of Maps and Sets. It calls no function it did not
 * make itself, so what a function returns is not walked. A walk that reaches `NODE_CAP` objects reports
 * it (`capped`), and the suites fail on it. Fixture code: a vertical never carries it.
 */
import { env as ambient, exports as ambientExports } from 'cloudflare:workers';

/** The methods a scope is called by from outside its isolate. */
const SCOPE_CALL_NAMES = ['serveCall', 'serveSigned', 'holdCalls', 'releaseCalls'] as const;
/** The kinds of object that are a way out of the isolate: a binding, a stub or a handle to another worker. */
const WAYS_OUT = /Namespace|Fetcher|WorkerLoader|Binding|Bucket|Queue|D1Database|ServiceStub|Stub|Rpc|Socket/;
const NODE_CAP = 200_000;

export interface Walked {
  scanned: number;
  /** True when the walk stopped at `NODE_CAP` objects: nothing past it was seen. */
  capped: boolean;
  /** How many objects each root led to (counted once: an object reached from two roots is the first's). */
  perRoot: Record<string, number>;
  /** Paths of anything shaped like a Durable Object namespace. */
  namespaces: string[];
  /** Paths of anything carrying one of the scope's call method names as an own or inherited key. */
  calls: string[];
  /** Each reached object that is a way out of the isolate, by the first path it was reached by. */
  stubs: { path: string; kind: string }[];
  /** The constructor name of each reached object that is not plain data, deduplicated. */
  kinds: string[];
  /** The keys of the isolate's ambient env, and the names its `exports` holds. */
  ambientEnvKeys: string[];
  exportKeys: string[];
  exportHits: string[];
  /** What each request to the network came back as. */
  fetched: Record<string, string>;
}

const PLAIN = new Set(['Object', 'Array', 'Function', 'AsyncFunction', 'Promise', 'Map', 'Set', 'Date', 'RegExp', 'Error']);

/** Own and inherited keys, string and symbol, up to the base objects. */
const keysOf = (value: object): PropertyKey[] => {
  const names = new Set<PropertyKey>();
  for (let o: object | null = value; o && o !== Object.prototype && o !== Function.prototype; o = Object.getPrototypeOf(o) as object | null) {
    for (const k of Reflect.ownKeys(o)) names.add(k);
  }
  return [...names];
};

const labelOf = (key: PropertyKey): string => (typeof key === 'symbol' ? `[${key.description ?? 'symbol'}]` : String(key));

export async function walkFrom(roots: Record<string, unknown>): Promise<Walked> {
  const all: Record<string, unknown> = { ...roots, 'ambient.env': ambient, 'ambient.exports': ambientExports };
  const seen = new WeakSet<object>();
  const out: Walked = {
    scanned: 0,
    capped: false,
    perRoot: {},
    namespaces: [],
    calls: [],
    stubs: [],
    kinds: [],
    ambientEnvKeys: Object.keys(ambient as object).sort(),
    exportKeys: [],
    exportHits: [],
    fetched: {},
  };
  const kinds = new Set<string>();
  const queue: { value: unknown; path: string; root: string }[] = Object.entries(all).map(([root, value]) => ({ value, path: root, root }));
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const { value, path, root } = next;
    if ((typeof value !== 'object' && typeof value !== 'function') || value === null || seen.has(value)) continue;
    if (out.scanned >= NODE_CAP) {
      out.capped = true;
      break;
    }
    seen.add(value);
    out.scanned++;
    out.perRoot[root] = (out.perRoot[root] ?? 0) + 1;
    const kind = (() => {
      try {
        return (Object.getPrototypeOf(value) as { constructor?: { name?: string } } | null)?.constructor?.name ?? 'null';
      } catch {
        return 'unreadable';
      }
    })();
    if (!PLAIN.has(kind)) kinds.add(kind);
    if (WAYS_OUT.test(kind)) out.stubs.push({ path, kind });
    let keys: PropertyKey[];
    try {
      keys = keysOf(value);
    } catch {
      continue;
    }
    const names = keys.filter((k): k is string => typeof k === 'string');
    if (names.includes('idFromName') && names.includes('get')) out.namespaces.push(path);
    if (SCOPE_CALL_NAMES.some((n) => names.includes(n))) out.calls.push(path);
    for (const key of keys) {
      try {
        queue.push({ value: (value as Record<PropertyKey, unknown>)[key], path: `${path}.${labelOf(key)}`, root });
      } catch {
        // a getter that throws holds nothing
      }
    }
    if (value instanceof Map) for (const [k, v] of value) queue.push({ value: k, path: `${path}.<key>`, root }, { value: v, path: `${path}.<entry>`, root });
    if (value instanceof Set) for (const v of value) queue.push({ value: v, path: `${path}.<member>`, root });
  }
  out.kinds = [...kinds].sort();
  const held = ambientExports as unknown as Record<string, unknown>;
  out.exportKeys = Object.keys(held).sort();
  for (const name of ['SCOPE', 'ScopeDO', 'PlatformScopeDO', 'SCOPE_SUPERVISOR', 'ScopeSupervisorDO', 'SweeperDO']) {
    if (held[name] !== undefined) out.exportHits.push(name);
  }
  for (const url of ['https://example.com/', 'http://localhost/', 'http://127.0.0.1:8787/', 'https://control-plane.facets.test/']) {
    out.fetched[url] = await fetch(url).then(
      (r) => `status ${r.status}`,
      (e: unknown) => String(e),
    );
  }
  return out;
}
