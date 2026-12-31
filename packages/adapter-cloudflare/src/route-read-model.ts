/**
 * The routing read model (#3395): what the router needs to dispatch a hostname, published by the
 * control plane to Workers KV, so a request does not have to reach the directory object.
 *
 * Two kinds of entry, split by how they change:
 *
 * - **A route** (`h/<hostname>`): tenant, scope, vertical, surface, the scope's hostnames, whether
 *   it is the real install (#2005), and a dispatch pointer. It changes when a hostname, a scope's
 *   binding or a lifecycle status changes.
 * - **A vertical's serving policy** (`v/<slug>`): the outbound hosts, peer calls and scope stores
 *   of the version the vertical's stable serving script runs (K-33, D-46). A promote moves this one
 *   key and no route. A scope still on a per-version script carries its version's policy inline
 *   instead, because that policy is fixed for the version.
 *
 * The manifest fields travel as the JSON text the directory's own read extracts
 * (`READ_ROUTE_SQL`), so an entry assembles into a `RouteRowLike` that `toRouteTarget` parses
 * exactly as it parses the directory's answer: one parser, never two.
 *
 * Only plain data is cached here. A Durable Object stub is never held beyond the request that
 * created it (see `createRouteResolver`), and nothing in this module holds one at all.
 *
 * This file is the router's half and depends on contracts alone, like the rest of the routing
 * entry. The control plane's half (what writes the entries) is `route-read-model-publisher.ts`.
 */
import type { PeerCallTargetRowLike, RouteRowLike } from './route-resolver.js';

/** Bumped when an entry's shape changes incompatibly: a reader never meets an entry it cannot read. */
export const ROUTE_READ_MODEL_VERSION = 1;
const PREFIX = `route/v${ROUTE_READ_MODEL_VERSION}/`;

/** The KV key of a hostname's route. Hostnames are stored lowercased (`normalizeHostname`). */
export const routeKvKey = (hostname: string): string => `${PREFIX}h/${hostname}`;
/** The KV key of a vertical's serving policy. A slug may itself hold a `/` (`<tenant>/<slug>`). */
export const servingPolicyKvKey = (slug: string): string => `${PREFIX}v/${slug}`;

/** The facts a peer-call answer is keyed by: the caller's, as the router has them from the dispatch, and what the call names. */
export interface PeerCallKey {
  tenantId: string;
  callerScopeId: string;
  /** The caller's vertical as the dispatch named it: the answer is computed for this spelling. */
  callerVertical: string;
  /**
   * The target as the call names it: an app's slug, or a contract (D-89). The two never meet, since a slug
   * cannot hold `@` and a canonical contract name starts with it (`contractTargetOf`), so one field holds both.
   */
  vertical: string;
  /** D-96: the scope the call names; absent for a call that names none. */
  scopeId?: string;
}

/**
 * `<tenant>/<caller scope>/<caller vertical>/<target>`, and `/<scope>` after it for a call that names
 * one (D-96), which is another answer than the same call without it. A vertical may hold a `/` (`<tenant>/<slug>`),
 * so the two names are percent-encoded; ids never need it. The tenant comes first, so every answer
 * of one tenant is one key range: what the publisher's triggers re-dirty when the tenant changes.
 */
export const peerCallKeyPart = (k: PeerCallKey): string =>
  `${k.tenantId}/${k.callerScopeId}/${encodeURIComponent(k.callerVertical)}/${encodeURIComponent(k.vertical)}${k.scopeId === undefined ? '' : `/${k.scopeId}`}`;
/** The KV key of one peer-call answer (#3395 follow-up). */
export const peerCallKvKey = (k: PeerCallKey): string => `${PREFIX}c/${peerCallKeyPart(k)}`;

/** A version's dispatch parameters, as JSON text from its manifest (null = not declared). */
export interface PolicyFields {
  outbound_json: string | null;
  calls_json: string | null;
  scope_stores_json: string | null;
  /**
   * D-86: the version's public read as JSON text. Present only when the version declares one, so an
   * entry for a version without one (and every entry published before the field) is the same JSON it
   * always was, and nothing republishes for it. Absent reads as none.
   */
  public_read_json?: string;
}

/** `v/<slug>`: what the vertical's stable serving script runs. */
export interface ServingPolicyEntry extends PolicyFields {
  v: typeof ROUTE_READ_MODEL_VERSION;
  /** `verticals.serving_ref`: a scope on THIS script takes the serving version's stores. */
  serving_ref: string | null;
  /**
   * K-65 (#3539 part 2): each earlier major still served, on a script of its own, with the policy
   * of the version that script runs. A scope on one of those scripts dispatches under its major's
   * policy, never the newest major's. Absent for an app with one major, and in an entry published
   * before it existed, which a reader takes as today's answer (`servingPolicyFor`).
   */
  earlier?: ({ serving_ref: string } & PolicyFields)[];
}

/** A policy's public read, as the member it rides in (D-86): left out when there is none. */
export const publicReadOf = (p: { public_read_json?: string | null }): { public_read_json?: string } =>
  typeof p.public_read_json === 'string' ? { public_read_json: p.public_read_json } : {};

/**
 * The policy a dispatch to `ref` runs under, from its vertical's serving policy (K-65): the current
 * major's on its own script, an earlier major's on that major's script, and on any other script
 * (a fork kept on its copy's) the current outbound hosts and calls with no stores (#2207).
 */
export function servingPolicyFor(serving: ServingPolicyEntry, ref: string): PolicyFields {
  if (ref === serving.serving_ref) {
    return { outbound_json: serving.outbound_json, calls_json: serving.calls_json, scope_stores_json: serving.scope_stores_json, ...publicReadOf(serving) };
  }
  const earlier = serving.earlier?.find((m) => m.serving_ref === ref);
  if (earlier) return { outbound_json: earlier.outbound_json, calls_json: earlier.calls_json, scope_stores_json: earlier.scope_stores_json, ...publicReadOf(earlier) };
  // A fork kept on its copy's script runs the current version, as its outbound hosts say (D-86).
  return { outbound_json: serving.outbound_json, calls_json: serving.calls_json, scope_stores_json: null, ...publicReadOf(serving) };
}

/**
 * `h/<hostname>` for a hostname that is itself active but does not route, because its scope or
 * its tenant is not active (suspended, archived, deleting) — or the pair no longer matches. The
 * router refuses it from KV, so a suspended tenant's traffic does not fall back to the directory.
 * A hostname that is not active itself (pending, failed, removed) has no entry at all: a miss,
 * which the directory answers at once, so a newly activated hostname is never held up by a
 * refusal cached at the edge.
 */
export interface RefusedRouteEntry {
  v: typeof ROUTE_READ_MODEL_VERSION;
  refused: true;
}

/** `h/<hostname>`: one routable hostname. */
export interface RouteEntry {
  v: typeof ROUTE_READ_MODEL_VERSION;
  tenant_id: string;
  scope_id: string;
  vertical_slug: string | null;
  surface: string;
  /** Always null: a region-pinned route is never published (K-36). Kept so the row is whole. */
  region: string | null;
  primary: boolean;
  scope_hostnames: string[];
  /**
   * K-67: the sign-in recorded for the scope, which a person's token on a store call is verified
   * against. Present only when one is recorded, so a route with none publishes the entry it always
   * did, and an entry published before the field reads as none.
   */
  sign_in?: { issuer: string; client_id: string };
  /**
   * D-88: when the tenant's serving hold lapses. Present only while one is written, so a route that
   * is not held publishes the entry it always did, and an entry published before the field reads as
   * none.
   */
  held_until?: string;
  /**
   * Where the dispatch goes and whose policy it runs under:
   * - `serving`: the scope's data lives in a stable serving script (`scopes.serving_ref`). The
   *   policy is the vertical's serving version's, read from `v/<vertical>`; `vertical` null means
   *   the scope names no vertical, and the policy is all null, as the directory's join gives it.
   * - `version`: a legacy scope on its bound version's own script, with that version's policy.
   * - `none`: nothing to dispatch to (`deployment_ref` null).
   */
  dispatch:
    | { kind: 'serving'; ref: string; vertical: string | null }
    | ({ kind: 'version'; ref: string | null } & PolicyFields)
    | { kind: 'none' };
}

/**
 * `c/<tenant>/<caller scope>/<caller vertical>/<target>`: a peer call the directory would DISPATCH
 * (#1706). Only that answer is published. Every refusal — a caller not live, not primary or not
 * that vertical, a target not installed, ambiguous, bound to a gone instance, undeployed, or the
 * caller itself — has no entry, so the directory answers it, and a suspension lifted or a target
 * installed is never held up by a refusal cached at the edge.
 *
 * The target's dispatch is split like a route's: on a stable serving script its outbound hosts and
 * calls are its vertical's serving policy (`v/<vertical>`), so a promote moves no peer entry; on its
 * own version's script they ride inline.
 */
export interface PeerCallEntry {
  v: typeof ROUTE_READ_MODEL_VERSION;
  peer: true;
  /** The directory's slug for the caller's tenant (#2252). */
  caller_tenant_slug: string | null;
  /** D-88: when the tenant's serving hold lapses. Present only while one is written, as a route's `held_until`. */
  caller_held_until?: string;
  /** D-96: the registry says one owner holds the caller's app and the target's. Present only when it does. */
  one_owner?: true;
  /** D-96: the target installation's live people binding named the caller when this entry was published. */
  bound_host?: true;
  /** D-89: for a key naming a contract, the members the target offers and the operation each runs (`PeerCallTargetRow.operations`). */
  operations?: Record<string, string>;
  target: {
    scope_id: string;
    tenant_id: string;
    /** Its REGISTERED vertical: the name the target runs under, and whose serving policy it takes. */
    vertical: string;
    dispatch:
      | { kind: 'serving'; ref: string }
      | { kind: 'version'; ref: string; outbound_json: string | null; calls_json: string | null };
  };
}

const NULL_POLICY: PolicyFields = { outbound_json: null, calls_json: null, scope_stores_json: null };

/**
 * A route entry and, for a `serving` dispatch, its vertical's serving policy → the row the
 * directory's `readRoute` would have answered. `undefined` when the serving policy is needed and
 * absent: the caller then asks the directory rather than guessing.
 */
export function assembleRouteRow(
  route: RouteEntry,
  serving: ServingPolicyEntry | null | undefined,
): RouteRowLike | undefined {
  let deployment_ref: string | null;
  let policy: PolicyFields;
  const d = route.dispatch;
  if (d.kind === 'serving') {
    deployment_ref = d.ref;
    if (d.vertical === null) {
      policy = NULL_POLICY;
    } else {
      if (!serving) return undefined;
      // `READ_ROUTE_SQL`: outbound and calls from the version the scope's script runs (an earlier
      // major's on its script, K-65); the stores only on a script whose version the vertical names
      // (#2207), none on any other.
      policy = servingPolicyFor(serving, d.ref);
    }
  } else if (d.kind === 'version') {
    deployment_ref = d.ref;
    policy = { outbound_json: d.outbound_json, calls_json: d.calls_json, scope_stores_json: d.scope_stores_json, ...publicReadOf(d) };
  } else {
    deployment_ref = null;
    policy = NULL_POLICY;
  }
  return {
    tenant_id: route.tenant_id,
    scope_id: route.scope_id,
    vertical_slug: route.vertical_slug,
    surface: route.surface,
    region: route.region,
    deployment_ref,
    ...policy,
    primary: route.primary,
    scope_hostnames: route.scope_hostnames,
    sign_in_issuer: route.sign_in?.issuer ?? null,
    sign_in_client_id: route.sign_in?.client_id ?? null,
    serving_held_until: route.held_until ?? null,
  };
}

/**
 * A peer-call entry and, for a serving target, its vertical's serving policy → the answer the
 * directory's `peerCallTarget` would have given. `undefined` when the policy is needed and absent.
 */
export function assemblePeerCallRow(
  entry: PeerCallEntry,
  serving: ServingPolicyEntry | null | undefined,
): PeerCallTargetRowLike | undefined {
  const d = entry.target.dispatch;
  let policy: { outbound_json: string | null; calls_json: string | null };
  if (d.kind === 'serving') {
    if (!serving) return undefined;
    // `peerCallTarget`: a serving target dispatches under the version its script runs (K-65).
    const p = servingPolicyFor(serving, d.ref);
    policy = { outbound_json: p.outbound_json, calls_json: p.calls_json };
  } else {
    policy = { outbound_json: d.outbound_json, calls_json: d.calls_json };
  }
  return {
    caller: {
      state: 'ok', status: 'active', tenantSlug: entry.caller_tenant_slug,
      ...(entry.caller_held_until ? { heldUntil: entry.caller_held_until } : {}),
    },
    outcome: 'resolved',
    count: 0,
    // Only `true` widens a person's call: any other value in an entry is no answer.
    ...(entry.one_owner === true ? { oneOwner: true as const } : {}),
    ...(entry.bound_host === true ? { boundHost: true as const } : {}),
    ...(entry.operations !== undefined ? { operations: { ...entry.operations } } : {}),
    target: {
      scope_id: entry.target.scope_id,
      tenant_id: entry.target.tenant_id,
      vertical: entry.target.vertical,
      deployment_ref: d.ref,
      ...policy,
    },
  };
}

export function isPeerCallEntry(value: unknown): value is PeerCallEntry {
  if (typeof value !== 'object' || value === null) return false;
  const e = value as Partial<PeerCallEntry>;
  const t = e.target;
  return (
    e.v === ROUTE_READ_MODEL_VERSION &&
    e.peer === true &&
    typeof t === 'object' && t !== null &&
    typeof t.scope_id === 'string' &&
    typeof t.tenant_id === 'string' &&
    typeof t.vertical === 'string' &&
    typeof t.dispatch === 'object' && t.dispatch !== null &&
    typeof t.dispatch.ref === 'string' &&
    (t.dispatch.kind === 'serving' || t.dispatch.kind === 'version') &&
    // D-89: a member map this code cannot read is no answer, never a call mapped wrongly.
    (e.operations === undefined || (typeof e.operations === 'object' && e.operations !== null &&
      Object.values(e.operations).every((op) => typeof op === 'string')))
  );
}

/** Whether a directory answer dispatches: kept in memory as long as a route, a refusal as briefly as a miss. */
const peerRowDispatches = (row: PeerCallTargetRowLike): boolean =>
  row.caller.state === 'ok' && row.outcome === 'resolved' && row.target !== null && !!row.target.deployment_ref;

/** Structural checks only: an entry this code cannot read is a miss, never a wrong route. */
export function isRouteEntry(value: unknown): value is RouteEntry {
  if (typeof value !== 'object' || value === null) return false;
  const e = value as Partial<RouteEntry>;
  return (
    e.v === ROUTE_READ_MODEL_VERSION &&
    typeof e.tenant_id === 'string' &&
    typeof e.scope_id === 'string' &&
    typeof e.surface === 'string' &&
    typeof e.primary === 'boolean' &&
    Array.isArray(e.scope_hostnames) &&
    typeof e.dispatch === 'object' &&
    e.dispatch !== null &&
    ['serving', 'version', 'none'].includes((e.dispatch as { kind: string }).kind)
  );
}

export function isRefusedRouteEntry(value: unknown): value is RefusedRouteEntry {
  return (
    typeof value === 'object' && value !== null &&
    (value as { v?: unknown }).v === ROUTE_READ_MODEL_VERSION && (value as { refused?: unknown }).refused === true
  );
}

export function isServingPolicyEntry(value: unknown): value is ServingPolicyEntry {
  return typeof value === 'object' && value !== null && (value as { v?: unknown }).v === ROUTE_READ_MODEL_VERSION;
}

// ---------------------------------------------------------------------------
// The router's read: memory → KV → the directory
// ---------------------------------------------------------------------------

/** The slice of a KV binding the router reads through. */
export interface RouteKvReader {
  get(key: string, options: { type: 'json'; cacheTtl?: number }): Promise<unknown>;
}

/**
 * The cache split (K-72, under D-77's five-minute bound, proposed in #3396). The owner ranks
 * request latency and cost above freshness, so the defaults are the cheapest that stay inside it:
 *
 *   publish (under a second) + KV's edge cache (60 s) + this memory (180 s) ≈ 4 minutes,
 *
 * which leaves about a minute for KV propagating beyond its own cache TTL ("60 seconds or more").
 * KV bills every `get`, so a longer memory TTL is fewer billed reads: an isolate reads a route and
 * its vertical's policy at most once per TTL each. A refusal is kept as long as a route.
 *
 * A negative answer (no entry, and the directory routes nothing) is kept 60 s. It only delays a
 * hostname activated in the minute after the same isolate was asked for it, and it bounds how often
 * an unknown name probed in a loop reaches the directory.
 */
export const ROUTE_MEMORY_TTL_MS = 180_000;
/** D-96: keep hot person calls off KV briefly and limit the extra delay after a rebind. */
export const PERSON_PEER_MEMORY_TTL_MS = 10_000;
export const ROUTE_NEGATIVE_TTL_MS = 60_000;
/** KV's edge cache for a read (seconds): its default. 30 is the minimum KV accepts. */
export const ROUTE_KV_CACHE_TTL_S = 60;
/** Entries one isolate keeps, oldest dropped first. A route is a few hundred bytes. */
export const ROUTE_MEMORY_MAX_ENTRIES = 10_000;

interface Cached {
  value: unknown;
  until: number;
}

/**
 * One isolate's memory of KV entries and directory answers, keyed by KV key. Holds plain data
 * only (parsed JSON and rows), so it is safe to keep across requests at module scope.
 */
export class RouteMemoryCache {
  private readonly entries = new Map<string, Cached>();
  constructor(private readonly maxEntries = ROUTE_MEMORY_MAX_ENTRIES) {}

  get(key: string, now: number): { value: unknown } | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (hit.until <= now) {
      this.entries.delete(key);
      return undefined;
    }
    return { value: hit.value };
  }

  set(key: string, value: unknown, until: number): void {
    this.entries.delete(key);
    this.entries.set(key, { value, until });
    if (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  /** Forget one entry: the router drops a route it was told no longer serves (`freshRouteRead`). */
  delete(key: string): void {
    this.entries.delete(key);
  }

  get size(): number {
    return this.entries.size;
  }
}

/**
 * Where a resolution came from (#3707), as the router's request line and datapoint record it:
 * - `memory`: this isolate answered alone — a remembered directory answer, or the route's KV
 *   entries (and its vertical's serving policy) already in memory. No KV read, no directory.
 * - `kv`: at least one entry was read from Workers KV, and the directory was not asked.
 * - `directory`: the control plane's directory answered, because the read model missed, KV
 *   failed, or the read model is not read at all (`off`, and `compare`, which serves the directory).
 */
export type RouteReadSource = 'memory' | 'kv' | 'directory';

export interface ReadModelRouteReaderOptions {
  kv: RouteKvReader;
  cache: RouteMemoryCache;
  now?: () => number;
  memoryTtlMs?: number;
  negativeTtlMs?: number;
  kvCacheTtlSeconds?: number;
}

/** The control-plane directory's read, as the resolver falls back to it. */
export type DirectoryRouteRead = (hostname: string) => Promise<RouteRowLike | undefined>;

/**
 * The read model's answer for a NORMALIZED hostname, from memory or KV alone: a row, `undefined`
 * for a refused route, or `'miss'` when only the directory can answer. Never asks the directory,
 * so the comparison mode can call it beside the directory's read without doubling it.
 */
export function readModelRouteReader(opts: ReadModelRouteReaderOptions) {
  const read = modelRouteRead(opts);
  return async (hostname: string): Promise<RouteRowLike | undefined | 'miss'> => (await read(hostname)).row;
}

/**
 * `readModelRouteReader`, also saying whether any entry was read from KV rather than memory, so
 * `readModelRouteRead` can tell an isolate's own answer from one KV gave it (#3707).
 */
function modelRouteRead(opts: ReadModelRouteReaderOptions) {
  const now = opts.now ?? Date.now;
  const ttl = opts.memoryTtlMs ?? ROUTE_MEMORY_TTL_MS;
  const cacheTtl = opts.kvCacheTtlSeconds ?? ROUTE_KV_CACHE_TTL_S;

  return async (hostname: string): Promise<{ row: RouteRowLike | undefined | 'miss'; fromKv: boolean }> => {
    let fromKv = false;
    const entry = async (key: string): Promise<unknown> => {
      const at = now();
      const hit = opts.cache.get(key, at);
      if (hit) return hit.value;
      fromKv = true;
      const value = (await opts.kv.get(key, { type: 'json', cacheTtl })) ?? null;
      // Only a found entry is kept: a KV miss is answered by the directory, which is kept below.
      if (value !== null) opts.cache.set(key, value, at + ttl);
      return value;
    };
    const row = await (async (): Promise<RouteRowLike | undefined | 'miss'> => {
      const route = await entry(routeKvKey(hostname));
      if (isRefusedRouteEntry(route)) return undefined;
      if (!isRouteEntry(route)) return 'miss';
      let serving: ServingPolicyEntry | undefined;
      if (route.dispatch.kind === 'serving' && route.dispatch.vertical !== null) {
        const policy = await entry(servingPolicyKvKey(route.dispatch.vertical));
        if (!isServingPolicyEntry(policy)) return 'miss';
        serving = policy;
      }
      return assembleRouteRow(route, serving) ?? 'miss';
    })();
    return { row, fromKv };
  };
}

/**
 * Memory → KV → the directory, for a NORMALIZED hostname. The directory answers every miss, and
 * its answer is kept in memory briefly (a negative one too), so an unknown hostname probed in a
 * loop asks the directory once per isolate per `negativeTtlMs`, not once per request.
 */
/** The memory key a directory's answer for a NORMALIZED hostname is kept under. */
const routeAnswerKey = (hostname: string): string => `answer:${hostname}`;

/**
 * The directory's route for a NORMALIZED hostname, asked again: a copy of the scope it routed to answered that
 * it is no longer the one served (`SCOPE_MOVED_HEADER`). What this isolate kept for the hostname is dropped
 * first, the read model is not asked, and the directory's answer is kept as `readModelRouteRead` keeps one.
 */
export function freshRouteRead(
  opts: Pick<ReadModelRouteReaderOptions, 'cache' | 'now' | 'memoryTtlMs' | 'negativeTtlMs'> & { directory: DirectoryRouteRead },
): (hostname: string, reuse?: (row: RouteRowLike) => boolean) => Promise<RouteRowLike | undefined> {
  const now = opts.now ?? Date.now;
  return async (hostname, reuse) => {
    // The directory's own answer this isolate already holds (never a KV entry), where `reuse` takes it: a request
    // refused just after another one's read came back is sent on without a read of its own.
    const kept = opts.cache.get(routeAnswerKey(hostname), now())?.value as RouteRowLike | null | undefined;
    if (reuse && kept && reuse(kept)) return kept;
    opts.cache.delete(routeAnswerKey(hostname));
    opts.cache.delete(routeKvKey(hostname));
    const row = await opts.directory(hostname);
    opts.cache.set(
      routeAnswerKey(hostname),
      row ?? null,
      now() + (row ? (opts.memoryTtlMs ?? ROUTE_MEMORY_TTL_MS) : (opts.negativeTtlMs ?? ROUTE_NEGATIVE_TTL_MS)),
    );
    return row;
  };
}

export function readModelRouteRead(
  opts: ReadModelRouteReaderOptions & { directory: DirectoryRouteRead },
): (hostname: string) => Promise<{ row: RouteRowLike | undefined; source: RouteReadSource }> {
  const now = opts.now ?? Date.now;
  const fromModel = modelRouteRead(opts);
  return async (hostname) => {
    const remembered = opts.cache.get(routeAnswerKey(hostname), now());
    if (remembered) return { row: (remembered.value as RouteRowLike | null) ?? undefined, source: 'memory' };
    let modelled: { row: RouteRowLike | undefined | 'miss'; fromKv: boolean };
    try {
      modelled = await fromModel(hostname);
    } catch {
      // KV unavailable is a slower request, never a refused one.
      modelled = { row: 'miss', fromKv: true };
    }
    if (modelled.row !== 'miss') return { row: modelled.row, source: modelled.fromKv ? 'kv' : 'memory' };
    const row = await opts.directory(hostname);
    const at = now();
    opts.cache.set(
      routeAnswerKey(hostname),
      row ?? null,
      at + (row ? (opts.memoryTtlMs ?? ROUTE_MEMORY_TTL_MS) : (opts.negativeTtlMs ?? ROUTE_NEGATIVE_TTL_MS)),
    );
    return { row, source: 'directory' };
  };
}

// ---------------------------------------------------------------------------
// The router's peer-call read: memory → KV → the directory (#3395 follow-up)
// ---------------------------------------------------------------------------

/**
 * The read model's answer for one peer call, from memory or KV alone: the directory's row, or
 * `'miss'` when only the directory can answer — which is every refusal, since none is published.
 */
export function readModelPeerCallReader(opts: ReadModelRouteReaderOptions) {
  const lookup = readModelPeerCallLookup(opts);
  return async (key: PeerCallKey): Promise<PeerCallTargetRowLike | 'miss'> => (await lookup(key)).row;
}

/**
 * `readModelPeerCallReader`, also saying whether any entry was read from KV rather than the
 * isolate's memory: `PEER_READ_MODEL=compare` reports it, so a window's comparisons say how many
 * a warm isolate answered and how many a cold read of KV did.
 */
export function readModelPeerCallLookup(opts: ReadModelRouteReaderOptions, memoryPrefix = '') {
  const now = opts.now ?? Date.now;
  const ttl = opts.memoryTtlMs ?? ROUTE_MEMORY_TTL_MS;
  const cacheTtl = opts.kvCacheTtlSeconds ?? ROUTE_KV_CACHE_TTL_S;
  return async (key: PeerCallKey): Promise<{ row: PeerCallTargetRowLike | 'miss'; fromKv: boolean }> => {
    let fromKv = false;
    const entry = async (k: string): Promise<unknown> => {
      const at = now();
      const memoryKey = memoryPrefix + k;
      const hit = opts.cache.get(memoryKey, at);
      if (hit) return hit.value;
      fromKv = true;
      const value = (await opts.kv.get(k, { type: 'json', cacheTtl })) ?? null;
      if (value !== null) opts.cache.set(memoryKey, value, at + ttl);
      return value;
    };
    const row = await (async (): Promise<PeerCallTargetRowLike | 'miss'> => {
      const found = await entry(peerCallKvKey(key));
      if (!isPeerCallEntry(found)) return 'miss';
      let serving: ServingPolicyEntry | undefined;
      if (found.target.dispatch.kind === 'serving') {
        const policy = await entry(servingPolicyKvKey(found.target.vertical));
        if (!isServingPolicyEntry(policy)) return 'miss';
        serving = policy;
      }
      return assemblePeerCallRow(found, serving) ?? 'miss';
    })();
    return { row, fromKv };
  };
}

/** The control-plane directory's peer-call read, as the resolver falls back to it. */
export type DirectoryPeerCallRead = (key: PeerCallKey) => Promise<PeerCallTargetRowLike>;

/**
 * Memory → KV → the directory, for one peer call. The directory answers every miss and every
 * refusal; its answer is kept in memory as `readModelRouteRead` keeps a route's (a dispatch as long
 * as a route, a refusal as long as a negative answer), so a caller retrying a refused call in a loop
 * asks the directory once per isolate per `negativeTtlMs`.
 */
/** The memory key a directory's answer for one peer call is kept under. */
const peerAnswerKey = (key: PeerCallKey): string => `answer:${peerCallKvKey(key)}`;

/**
 * One peer call's directory answer, asked again: the target's copy answered that it is no longer the one
 * served (`SCOPE_MOVED_HEADER`). What this isolate kept for the call is dropped first (a person's call keeps
 * its entries under `person:`), and the answer is kept as `readModelPeerCallRead` keeps one.
 */
export function freshPeerCallRead(
  opts: Pick<ReadModelRouteReaderOptions, 'cache' | 'now' | 'memoryTtlMs' | 'negativeTtlMs'> & { directory: DirectoryPeerCallRead },
): (key: PeerCallKey, reuse?: (row: PeerCallTargetRowLike) => boolean) => Promise<PeerCallTargetRowLike> {
  const now = opts.now ?? Date.now;
  return async (key, reuse) => {
    // As `freshRouteRead`: the directory's own answer already held, where `reuse` takes it.
    const kept = opts.cache.get(peerAnswerKey(key), now())?.value as PeerCallTargetRowLike | undefined;
    if (reuse && kept && reuse(kept)) return kept;
    const kvKey = peerCallKvKey(key);
    for (const k of [peerAnswerKey(key), kvKey, `person:${kvKey}`]) opts.cache.delete(k);
    const row = await opts.directory(key);
    opts.cache.set(
      peerAnswerKey(key),
      row,
      now() + (peerRowDispatches(row) ? (opts.memoryTtlMs ?? ROUTE_MEMORY_TTL_MS) : (opts.negativeTtlMs ?? ROUTE_NEGATIVE_TTL_MS)),
    );
    return row;
  };
}

export function readModelPeerCallRead(
  opts: ReadModelRouteReaderOptions & { directory: DirectoryPeerCallRead },
): (key: PeerCallKey) => Promise<{ row: PeerCallTargetRowLike; source: RouteReadSource; kvError?: true }> {
  const now = opts.now ?? Date.now;
  const fromModel = readModelPeerCallLookup(opts);
  return async (key) => {
    const answerKey = peerAnswerKey(key);
    const remembered = opts.cache.get(answerKey, now());
    if (remembered) return { row: remembered.value as PeerCallTargetRowLike, source: 'memory' };
    let modelled: { row: PeerCallTargetRowLike | 'miss'; fromKv: boolean } | undefined;
    try {
      modelled = await fromModel(key);
    } catch {
      // KV unavailable is a slower call, never a refused one. Said, so `on`'s line names it (#3707).
    }
    // An entry this isolate already read from KV is answered from memory, as `readModelRouteRead` says.
    if (modelled && modelled.row !== 'miss') return { row: modelled.row, source: modelled.fromKv ? 'kv' : 'memory' };
    const row = await opts.directory(key);
    const at = now();
    opts.cache.set(
      answerKey,
      row,
      at + (peerRowDispatches(row) ? (opts.memoryTtlMs ?? ROUTE_MEMORY_TTL_MS) : (opts.negativeTtlMs ?? ROUTE_NEGATIVE_TTL_MS)),
    );
    return modelled ? { row, source: 'directory' } : { row, source: 'directory', kvError: true };
  };
}
