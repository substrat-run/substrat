/**
 * What a bundle running in an app's facet can reach, found by walking from every root it holds: its
 * env, its context, the ambient `env` and `exports` of `cloudflare:workers`, `globalThis`, a handle it
 * was given, and the network. The walk reads property names only (an RPC stub answers any name), so it
 * reports what is there, not what a stub would claim. Fixture code: a vertical never carries it.
 */
import { env as ambient, exports as ambientExports } from 'cloudflare:workers';

/** The methods a scope is called by from outside its isolate. */
const SCOPE_CALL_NAMES = ['serveCall', 'serveSigned', 'holdCalls', 'releaseCalls'] as const;

export interface Walked {
  scanned: number;
  /** Paths of anything shaped like a Durable Object namespace. */
  namespaces: string[];
  /** Paths of anything carrying one of those method names as an own or inherited key. */
  calls: string[];
  /** The constructor name of each reached object that is not plain data, deduplicated. */
  kinds: string[];
  /** The names `exports` holds, and which of the platform's own class names it answers. */
  exportKeys: string[];
  exportHits: string[];
  /** What each request to the network came back as. */
  fetched: Record<string, string>;
}

const keysOf = (value: object): string[] => {
  const names = new Set<string>();
  for (let o: object | null = value; o && o !== Object.prototype && o !== Function.prototype; o = Object.getPrototypeOf(o) as object | null) {
    for (const k of Reflect.ownKeys(o)) if (typeof k === 'string') names.add(k);
  }
  return [...names];
};

export async function walkFrom(roots: Record<string, unknown>): Promise<Walked> {
  const seen = new WeakSet<object>();
  const out: Walked = { scanned: 0, namespaces: [], calls: [], kinds: [], exportKeys: [], exportHits: [], fetched: {} };
  const kinds = new Set<string>();
  const visit = (value: unknown, path: string, depth: number): void => {
    if ((typeof value !== 'object' && typeof value !== 'function') || value === null || seen.has(value) || out.scanned > 40_000) return;
    seen.add(value);
    out.scanned++;
    const ctor = (() => {
      try {
        return (Object.getPrototypeOf(value) as { constructor?: { name?: string } } | null)?.constructor?.name ?? 'null';
      } catch {
        return 'unreadable';
      }
    })();
    if (!['Object', 'Array', 'Function', 'AsyncFunction', 'Promise', 'Map', 'Set', 'Date', 'RegExp', 'Error'].includes(ctor)) kinds.add(ctor);
    let names: string[] = [];
    try {
      names = keysOf(value);
    } catch {
      return;
    }
    if (names.includes('idFromName') && names.includes('get')) out.namespaces.push(path);
    if (SCOPE_CALL_NAMES.some((n) => names.includes(n))) out.calls.push(path);
    if (depth >= 4) return;
    for (const name of names) {
      let child: unknown;
      try {
        child = (value as Record<string, unknown>)[name];
      } catch {
        continue;
      }
      visit(child, `${path}.${name}`, depth + 1);
    }
  };
  for (const [name, root] of Object.entries(roots)) visit(root, name, 0);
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
  void ambient;
  return out;
}
