import {
  callDepthMessage,
  callsDeclares,
  contractTargetOf,
  instant,
  PEER_CALL_DEPTH_MAX,
  peerRecording,
  previewCallerMessage,
  publicReadOfJson,
  routeTarget,
  scopeSignIn,
  isServingHeld,
  SERVING_HELD_DETAIL,
  namedScopeRefusedMessage,
  undeclaredCallMessage,
  type PeerCaller,
  type PeerRecording,
  type RouteTarget,
} from '@substrat-run/contracts';
import {
  freshPeerCallRead,
  freshRouteRead,
  peerCallKvKey,
  readModelPeerCallLookup,
  readModelPeerCallRead,
  PERSON_PEER_MEMORY_TTL_MS,
  readModelRouteRead,
  readModelRouteReader,
  type PeerCallKey,
  type RouteKvReader,
  type RouteMemoryCache,
  type RouteReadSource,
} from './route-read-model.js';

export {
  RouteMemoryCache,
  ROUTE_KV_CACHE_TTL_S,
  ROUTE_MEMORY_TTL_MS,
  ROUTE_NEGATIVE_TTL_MS,
  assembleRouteRow,
  assemblePeerCallRow,
  peerCallKvKey,
  routeKvKey,
  servingPolicyKvKey,
  type PeerCallEntry,
  type PeerCallKey,
  type RefusedRouteEntry,
  type RouteEntry,
  type RouteKvReader,
  type RouteReadSource,
  type ServingPolicyEntry,
} from './route-read-model.js';
export {
  PEER_READ_EVIDENCE_BOUND_MS,
  PEER_REVOCATION_ESTIMATE_MS,
  peerComparisonsIn,
  peerOnReadEvidence,
  peerReadEvidence,
  renderPeerOnReadEvidence,
  renderPeerReadEvidence,
  type PeerDirectoryFallbacks,
  type PeerMismatchRun,
  type PeerOnReadEvidence,
  type PeerOnReadGap,
  type PeerReadEvidence,
  type PeerReadGap,
  type PeerRevocation,
  type PeerUnpublishedRun,
} from './peer-read-evidence.js';
import type { RelaySubscribersReader, RelaySubscribersRow } from './relay-subscribers.js';

/**
 * Hostname → route target, for the router worker (K-26).
 *
 * Deliberately NOT `CloudflareScopeHost`. That coordinator needs a `SCOPE`
 * namespace binding because it can open scope DOs, and the router has no business
 * doing that — it resolves a name and forwards. Handing it the full host would give
 * it authority over every tenant's data to save one file.
 *
 * So this is the whole surface: one directory read, and no way to reach a scope.
 * The router's wrangler config binds `CONTROL_PLANE` and nothing else, which makes
 * that boundary a deployment fact rather than a convention.
 */

/** A route row as the control-plane DO's `readRoute` hands it back. */
export interface RouteRowLike {
  tenant_id: string;
  scope_id: string;
  vertical_slug: string | null;
  surface: string;
  region: string | null;
  /** The scope's bound version's dispatch script, joined in the read. */
  deployment_ref?: string | null;
  /** The dispatched code's declared outbound surface (#303) as JSON text — the
   *  `outbound` array lifted from the resolved version's manifest in the same read.
   *  Null = a pre-#303 manifest (or no version), which dispatches unenforced. */
  outbound_json?: string | null;
  /** The dispatched code's declared outgoing peer calls (#1706) as JSON text, on the
   *  same terms as `outbound_json`: null for a version pushed before the declaration. */
  calls_json?: string | null;
  /** `scopeStores` from the same manifest. Absent on a resolver that predates it. */
  scope_stores_json?: string | null;
  /** `publicRead` from the same manifest (D-86). Absent on a resolver that predates it: none. */
  public_read_json?: string | null;
  /** Whether the scope is the real install (#2005), decided by the control-plane DO. Absent
   *  from one that predates the field, which resolves `primary: true` — the skew window
   *  `routeTarget` documents. */
  primary?: boolean;
  /** Every active hostname of the same scope (#2005); absent from a pre-field DO, which
   *  resolves `[]` — only the requested hostname is the scope's own. */
  scope_hostnames?: string[];
  /** K-67: the sign-in recorded for the scope. Absent from a resolver that predates it, and null
   *  when none is recorded: either resolves `signIn: null`. */
  sign_in_issuer?: string | null;
  sign_in_client_id?: string | null;
  /** D-88: when the tenant's serving hold lapses. Absent from a resolver that predates it, and null
   *  when the tenant is not held: either resolves `servingHeldUntil: null`. */
  serving_held_until?: string | null;
}

/** The one method this needs from the control-plane DO. */
export interface HostnameReader {
  /**
   * `publish` (#3395) asks the directory to publish the route to the read model when it holds
   * none yet. A directory that predates it ignores the argument and answers the same row.
   */
  readRoute(hostname: string, opts?: { publish?: boolean }): Promise<RouteRowLike | undefined>;
}

export type RouteResolver = (hostname: string) => Promise<RouteTarget | undefined>;

function scopeStoresOf(json: string | null | undefined): { binding: string; driver: string }[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      if (typeof entry !== 'object' || entry === null) return [];
      const binding = Reflect.get(entry, 'binding');
      const driver = Reflect.get(entry, 'driver');
      return typeof binding === 'string' && typeof driver === 'string' ? [{ binding, driver }] : [];
    });
  } catch {
    return [];
  }
}

/**
 * K-67: the recorded sign-in, when both halves are there and well formed. A malformed record never
 * breaks routing: it resolves no sign-in, so a person's token is refused, as with none recorded.
 */
function signInOf(row: RouteRowLike): RouteTarget['signIn'] {
  if (!row.sign_in_issuer || !row.sign_in_client_id) return null;
  const parsed = scopeSignIn.safeParse({ issuer: row.sign_in_issuer, clientId: row.sign_in_client_id });
  return parsed.success ? parsed.data : null;
}

/**
 * D-88: the tenant's serving hold, when it is a well-formed instant. A malformed one never breaks
 * routing: it reads as no hold, so the request is served, as with none written.
 */
function servingHeldUntilOf(row: RouteRowLike): string | null {
  const parsed = instant.safeParse(row.serving_held_until);
  return parsed.success ? parsed.data : null;
}

/** A hostname row → what the router dispatches on. Shared with `CloudflareScopeHost`
 * so the two cannot drift on what "resolvable" means. */
export function toRouteTarget(row: RouteRowLike | undefined): RouteTarget | undefined {
  // No status check here: `readRoute` gates hostname, scope and tenant lifecycle in SQL, the same
  // way adapter-sqlite's `resolveHostname` does. One place decides what resolves.
  if (!row) return undefined;
  // The declared outbound surface rides as JSON text from the directory read (#303).
  // A row that carries none — pre-#303 manifest, no bound version — resolves null,
  // which the egress worker treats as unenforced-but-metered, never as deny-all.
  let outboundHosts: string[] | null = null;
  if (row.outbound_json) {
    try {
      const parsed = JSON.parse(row.outbound_json) as unknown;
      if (Array.isArray(parsed)) {
        outboundHosts = parsed.filter((h): h is string => typeof h === 'string');
      }
    } catch {
      // Malformed JSON never breaks routing — the request still dispatches, unenforced.
    }
  }
  // #1706: the declared outgoing peer calls, lifted from the same manifest on the same
  // terms — null for a version that predates the declaration, which is unenforced.
  let calls: string[] | null = null;
  if (row.calls_json) {
    try {
      const parsed = JSON.parse(row.calls_json) as unknown;
      if (Array.isArray(parsed)) calls = parsed.filter((v): v is string => typeof v === 'string');
    } catch {
      // Malformed JSON never breaks routing, exactly as above.
    }
  }
  return routeTarget.parse({
    tenantId: row.tenant_id,
    scopeId: row.scope_id,
    verticalSlug: row.vertical_slug,
    deploymentRef: row.deployment_ref ?? null,
    surface: row.surface,
    region: row.region,
    outboundHosts,
    // D-86: malformed or absent reads as none, so an undeclared host stays refused.
    publicRead: publicReadOfJson(row.public_read_json),
    calls,
    scopeStores: scopeStoresOf(row.scope_stores_json),
    // #2005: absent only from a control-plane DO that predates the field, which the schema
    // defaults to `true` — see RouteRowLike.
    primary: row.primary,
    hostnames: row.scope_hostnames,
    signIn: signInOf(row),
    servingHeldUntil: servingHeldUntilOf(row),
  });
}

/** DNS is case-insensitive, so the map is normalized and lookups must match. */
export const normalizeHostname = (hostname: string): string => hostname.toLowerCase();

/**
 * A resolver over the control-plane directory.
 *
 * No actor and no audit entry: this runs once per request, the same machine-path
 * carve-out `resolveIdentity` has (K-24). Only `active` bindings resolve, so a
 * hostname still validating DNS or one whose certificate failed is simply unknown.
 *
 * The directory requires an active hostname, correctly paired active scope and
 * active owning tenant (#1713). CP-less verticals rely on this request-path gate;
 * CP-backed `getScope` retains its own check. No lifecycle state crosses the wire.
 * Direct/background calls and already-dispatched requests remain outside this gate.
 *
 * This resolver is uncached, per request: K-26 deferred cache invalidation to open
 * question 5, because a cached route that keeps serving a suspended tenant blunts
 * suspension — which §7 calls a live weapon. `createReadModelRouteResolver` below is the
 * cached answer (#3395, K-72 proposed): the scope refuses a suspension as soon as its
 * lifecycle delivery lands, and the router's cache is bounded.
 */
export function createRouteResolver(controlPlane: DurableObjectNamespace): RouteResolver {
  return async (hostname: string) => {
    // The stub is created HERE, per request, and never held across one.
    //
    // A Durable Object stub is an I/O object bound to the request that created it.
    // Reusing one from a previous request fails with "Cannot perform I/O on behalf of
    // a different request", and it fails in the cruellest possible way: the first
    // request after a cold start succeeds, so it looks fine locally and in any test
    // that sends one request, then throws for every request after it in production.
    //
    // Only the NAMESPACE may be held across requests. Nothing derived from it may be.
    const cp = controlPlane.get(
      controlPlane.idFromName('control-plane'),
    ) as unknown as HostnameReader;
    return toRouteTarget(await cp.readRoute(normalizeHostname(hostname)));
  };
}

/**
 * A route asked of the directory again, never of the read model: a copy of the scope the router routed to
 * answered that it is no longer the one served (`SCOPE_MOVED_HEADER`). With the router's memory (`cache`), what
 * it kept for the hostname is dropped and the directory's answer is kept in its place, so the requests after
 * this one read it there. The directory is asked to publish what it answers, as on any miss. Where the
 * directory's own answer is already held and `reuse` takes it (another script for the same scope), it is
 * answered from memory without a read: of the requests refused during one move, only the first pays.
 */
export function createFreshRouteResolver(opts: {
  controlPlane: DurableObjectNamespace;
  cache?: RouteMemoryCache;
  now?: () => number;
}): (hostname: string, reuse?: (target: RouteTarget) => boolean) => Promise<RouteTarget | undefined> {
  const directory = async (hostname: string) => {
    const cp = opts.controlPlane.get(opts.controlPlane.idFromName('control-plane')) as unknown as HostnameReader;
    return cp.readRoute(hostname, { publish: true });
  };
  const read: ReturnType<typeof freshRouteRead> = opts.cache
    ? freshRouteRead({ cache: opts.cache, directory, ...(opts.now ? { now: opts.now } : {}) })
    : (hostname) => directory(hostname);
  return async (hostname, reuse) => {
    const taken = reuse ? (row: RouteRowLike) => { const t = toRouteTarget(row); return t !== undefined && reuse(t); } : undefined;
    return toRouteTarget(await read(normalizeHostname(hostname), taken));
  };
}

/**
 * How the router reads routes (#3395):
 * - `off`: the directory on every request, as above.
 * - `compare`: the directory serves; the read model is read beside it and every disagreement or
 *   miss is logged. Nothing is served from KV, so this is safe to run before trusting it.
 * - `on`: memory → KV → the directory, which answers every miss and publishes what it answered.
 */
export type RouteReadModelMode = 'off' | 'compare' | 'on';

/** A deployment value → a mode. Anything unrecognised is `off`: the flag can only fail safe. */
export const routeReadModelModeOf = (raw: string | undefined): RouteReadModelMode =>
  raw === 'on' || raw === 'compare' ? raw : 'off';

/**
 * How one request's route was read (#3707): the mode the router ran in, and where the answer came
 * from. The router records it on its request line and datapoint, so the mode a deployment runs is
 * read from its traffic rather than from a secret nobody can read back.
 */
export interface RouteResolution {
  mode: RouteReadModelMode;
  source: RouteReadSource;
}

/** The resolution of a resolver that reads the directory alone: `off`, whatever the flag asked for. */
export const DIRECTORY_RESOLUTION: RouteResolution = { mode: 'off', source: 'directory' };

/** One comparison's outcome, as `compare` logs it. A match is not logged, only counted by absence. */
export interface RouteReadModelComparison {
  hostname: string;
  outcome: 'mismatch' | 'miss' | 'error';
  directory: RouteTarget | undefined;
  readModel: RouteTarget | undefined;
}

export interface ReadModelResolverOptions {
  controlPlane: DurableObjectNamespace;
  kv: RouteKvReader;
  /** Module-scope, shared across requests: it holds plain data only. */
  cache: RouteMemoryCache;
  mode: Exclude<RouteReadModelMode, 'off'>;
  /** `compare` runs its read model half here, off the response's path. */
  waitUntil?: (promise: Promise<unknown>) => void;
  /** `compare`'s report of a disagreement. Defaults to one JSON log line. */
  report?: (comparison: RouteReadModelComparison) => void;
  /**
   * #3707: told how each call was answered, before it returns. `compare` always says `directory`,
   * since that is what it serves; its read-model half is `report`'s. Never throws into a request.
   */
  observe?: (resolution: RouteResolution) => void;
  now?: () => number;
}

const logComparison = (c: RouteReadModelComparison): void => {
  console.log(JSON.stringify({ router: 'route-read-model', ...c }));
};

/**
 * The read-model resolver (#3395). Like `createRouteResolver`, the directory stub is created per
 * call and never held: the cache keeps rows and KV entries, which are plain data.
 */
export function createReadModelRouteResolver(opts: ReadModelResolverOptions): RouteResolver {
  const directory = (publish: boolean) => async (hostname: string) => {
    const cp = opts.controlPlane.get(opts.controlPlane.idFromName('control-plane')) as unknown as HostnameReader;
    return publish ? cp.readRoute(hostname, { publish: true }) : cp.readRoute(hostname);
  };
  const base = { kv: opts.kv, cache: opts.cache, ...(opts.now ? { now: opts.now } : {}) };
  const observe = (resolution: RouteResolution): void => {
    try {
      opts.observe?.(resolution);
    } catch {
      // Telemetry must never fail a request.
    }
  };
  if (opts.mode === 'on') {
    const read = readModelRouteRead({ ...base, directory: directory(true) });
    return async (hostname) => {
      const { row, source } = await read(normalizeHostname(hostname));
      observe({ mode: 'on', source });
      return toRouteTarget(row);
    };
  }
  const fromModel = readModelRouteReader(base);
  const report = opts.report ?? logComparison;
  return async (hostname) => {
    const normalized = normalizeHostname(hostname);
    const served = toRouteTarget(await directory(false)(normalized));
    observe({ mode: 'compare', source: 'directory' });
    const compare = (async () => {
      let modelled: RouteRowLike | undefined | 'miss';
      try {
        modelled = await fromModel(normalized);
      } catch {
        report({ hostname: normalized, outcome: 'error', directory: served, readModel: undefined });
        return;
      }
      if (modelled === 'miss') {
        // A miss for a hostname the directory does not route either is the agreement: nothing.
        if (served) report({ hostname: normalized, outcome: 'miss', directory: served, readModel: undefined });
        return;
      }
      const readModel = toRouteTarget(modelled);
      if (JSON.stringify(readModel) !== JSON.stringify(served)) {
        report({ hostname: normalized, outcome: 'mismatch', directory: served, readModel });
      }
    })();
    if (opts.waitUntil) opts.waitUntil(compare);
    else await compare;
    return served;
  };
}

// ---------------------------------------------------------------------------
// Peer calls (#1706) — the router's half of one vertical calling another
// ---------------------------------------------------------------------------

/** The one method the peer resolver needs from the control-plane DO. */
export interface PeerCallReader {
  /**
   * `publish` (#3395 follow-up) asks the directory to publish a dispatchable answer to the read
   * model. A directory that predates it ignores the argument and answers the same row. `scopeId`
   * (D-96) is the scope the call names; a directory that predates it answers another, which
   * `peerCallDecisionOf` refuses. `serving` (D-96, #3436) is the install whose call the caller is
   * serving; a directory that predates it never answers `asks`, so such a call is refused as before.
   */
  peerCallTarget(
    tenantId: string,
    callerScopeId: string,
    callerVertical: string,
    vertical: string,
    opts?: { publish?: boolean; environments?: boolean; explain?: boolean; recorded?: boolean; scopeId?: string; serving?: string },
  ): Promise<PeerCallTargetRowLike>;
}

/** `peerCallTarget`'s answer, as the router reads it. */
export interface PeerCallTargetRowLike {
  /** `environment` (D-83, #3530 step 5): the named environment the caller is the scope of; absent for an install. */
  caller: {
    state: 'ok' | 'unknown' | 'not-primary' | 'inactive';
    status: string | null;
    tenantSlug?: string | null;
    /** D-88: when the tenant's serving hold lapses; absent when it is not held. */
    heldUntil?: string;
    environment?: string;
    /** D-83 (#3530): the environment of the target app the caller's was paired with, when not its own name's. */
    pair?: string;
    /**
     * #3491: the caller's connection reach (`connectionReachIn`), beside `environment`. A directory from
     * before never says it, and then an environment's relay is refused.
     */
    reach?: 'all' | 'own' | 'none';
  };
  /** `master-unbound` (K-63): the target is the caller's people master, not bound as one (`readPeerCallTarget`). */
  outcome: 'resolved' | 'not-installed' | 'ambiguous' | 'bound-unavailable' | 'master-unbound';
  count: number;
  target: {
    scope_id: string;
    tenant_id: string;
    vertical: string | null;
    deployment_ref: string | null;
    outbound_json: string | null;
    calls_json: string | null;
  } | null;
  /**
   * #3707: the call is residency-pinned (K-36), so the directory will never publish its answer. Said
   * only when `on` asks (`explain`), and only when true, so `on` can name why it asked the directory.
   */
  pinned?: true;
  /**
   * D-83 (#3530): the recording a named environment with no pair is answered from, handed only to a
   * router that asked (`recorded`), beside `not-installed`, as JSON text. A directory from before never sets it.
   */
  recorded?: string;
  /** D-96 (#3436): the target was reached only as the install the caller serves; set only when `serving` was asked. */
  asks?: 'person';
  /** D-96: the registry says one owner holds the caller's app and the target's. A directory from before never says it. */
  oneOwner?: true;
  /** D-96: the publisher found the caller in the target's people binding. */
  boundHost?: true;
  /** D-89: for a call naming a contract, the members the target offers, each with its operation. */
  operations?: Record<string, string>;
  /** D-89: on an ambiguous answer to a call naming a contract, the installs it is bound to. */
  boundTo?: string[];
}

/**
 * What the router does with a peer call: dispatch it to one instance, or refuse it with a
 * reason a builder can act on. A discriminated union, so a caller cannot read a refusal as a
 * destination — the shape `Decision` and `Coverage` use elsewhere, for that reason.
 */
export type PeerCallDecision =
  | {
      outcome: 'dispatch';
      /** The target instance and the script it runs — what `DISPATCH.get` takes. `vertical` is
       *  the target's REGISTERED name (a pinned `<tenant>/<slug>` included), so the same scope
       *  runs under one name whether it was reached publicly or by a peer. */
      tenantId: string;
      scopeId: string;
      vertical: string;
      /** The caller's tenant's directory slug (#2252), handed to the target's door beside the
       *  caller so a pinned caller meets a bare `peers` entry. `null` from a control plane
       *  predating it: the door then matches exactly, as before. */
      callerTenantSlug: string | null;
      deploymentRef: string;
      /** The TARGET's own dispatch parameters, one hop deeper than the caller's. */
      outboundHosts: string[] | null;
      calls: string[] | null;
      depth: number;
      /**
       * D-83 (#3530 step 5): the named environment the caller is in, or null for production's install
       * calling production's. Its target is that environment's pair, of the same name or the one a person
       * paired it with. A target in a named environment is not an install, so its dispatch is
       * `primary: false` (#2005): it causes no outbound effects, as every preview does.
       */
      environment: string | null;
      /**
       * D-83 (#3530): the named environment the TARGET is the scope of: the caller's own name, or the
       * one a person paired it with. Absent exactly when `environment` is null, so production's decision
       * is the one it always was, in a log line and a read-model comparison alike.
       */
      targetEnvironment?: string;
      /**
       * #3491 (D-83): the calling environment's connection reach, as the directory decided it
       * (`connectionReachIn`). Present exactly when `environment` is not null. A peer call does not read
       * it; the broker relay carries an environment's message only from `own`.
       */
      callerReach?: 'all' | 'own' | 'none';
      /**
       * D-96 (#3436): the target is the install whose call the caller is serving, reached for that
       * alone, so its door admits the person contract's questions and nothing more. The router hands
       * it to the door on the verified caller (`asks`), where the caller's own code cannot reach it.
       */
      asks?: 'person';
      /**
       * D-96: one owner holds the caller's app and the target's, as the registry says, so a call
       * carrying a person's token may write there directly. The router hands it to the door beside
       * the call, never from the caller; absent, such a call to an app that owns its people reads.
       */
      oneOwner?: true;
      boundHost?: true;
      /**
       * D-89: the call named a contract, and these are the members of it the target offers, each with
       * the operation it runs. The router dispatches the operation the call's member maps to, and
       * refuses a member absent here. Absent for a call naming an app.
       */
      operations?: Readonly<Record<string, string>>;
    }
  | {
      /**
       * D-83 (#3530): a named environment whose target app has no environment of its name, answered
       * from the recording it was given for that app. Nothing is dispatched: no instance of the target
       * app runs, production's least of all. Only a resolver asked to (`recorded`) decides this.
       */
      outcome: 'recorded';
      environment: string;
      /** The environment of the target app the caller's is paired with: its own name, unless a person paired it with another. */
      pair: string;
      /** The target app, as the call names it. */
      vertical: string;
      recording: PeerRecording;
    }
  | { outcome: 'refused'; code: 'not_found' | 'conflict' | 'forbidden' | 'unavailable'; message: string };

/**
 * A decision as a log line holds it: a recorded answer's recording is the other app's data, so only
 * its size is written. Every other decision is written as it is.
 */
export const loggedPeerCallDecision = (d: PeerCallDecision): unknown =>
  d.outcome === 'recorded' ? { ...d, recording: { calls: d.recording.calls.length } } : d;

const jsonList = (raw: string | null | undefined): string[] | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : null;
  } catch {
    return null;
  }
};

/**
 * How the router reads peer-call answers (#3395 follow-up, K-72): its own switch, `PEER_READ_MODEL`,
 * with the same three modes as routes. Off reads the directory on every call, as before.
 */
export interface PeerReadModelOptions {
  kv: RouteKvReader;
  /** Module-scope, shared across requests: it holds plain data only. */
  cache: RouteMemoryCache;
  mode: Exclude<RouteReadModelMode, 'off'>;
  /** `compare` checks the read model here. A person's cold miss asks for publication here. */
  waitUntil?: (promise: Promise<unknown>) => void;
  /** `compare`'s report of each comparison, agreements included. Defaults to one JSON log line. */
  report?: (comparison: PeerReadModelComparison) => void;
  /** `on`'s report of each read, before the call goes on (#3707). Defaults to one JSON log line. Never throws into a call. */
  observe?: (read: PeerReadModelOnRead) => void;
  now?: () => number;
}

/**
 * Why `on` asked the directory for a peer answer (#3707), the first that holds:
 *
 * - `kv-error`: the read model could not be read.
 * - `refusal`: the directory refused. A refusal is never published, so it is always the directory's.
 * - `environment`: a named environment's call (D-83), which the read model does not hold.
 * - `pinned`: the caller or the target is residency-pinned (K-36), so its answer is never published.
 * - `unpublished`: a dispatch the read model does not hold yet — the key's first ask, or one before
 *   the directory's flush. A key that stays unpublished past D-77's bound is a defect the judge names.
 */
export type PeerDirectoryReason = 'kv-error' | 'refusal' | 'environment' | 'pinned' | 'unpublished';

/**
 * One read under `PEER_READ_MODEL=on`, as it logs it (`router: 'peer-read-model'`, `mode: 'on'`): where
 * the answer came from, the decision's outcome alone, and the reason when the directory answered.
 * `memory` includes an answer this isolate remembered from the directory, as a route's does. Only a
 * call that reaches the read is reported: the depth and the declaration refuse before any read.
 */
export interface PeerReadModelOnRead {
  mode: 'on';
  key: PeerCallKey;
  source: RouteReadSource;
  outcome: PeerCallDecision['outcome'];
  /** Present exactly when `source` is `directory`. */
  reason?: PeerDirectoryReason;
  /** When the read ran, ISO 8601, from the resolver's clock. */
  at: string;
  /**
   * Milliseconds from before the read-model lookup to its answer, read from the resolver's clock
   * (`now`, else `Date.now`); the gates' decision is not in it. **A Worker's clock only advances over
   * I/O**: a KV or directory read is I/O, so it is measured, while a `memory` hit does no I/O and
   * reads `0`, which is the right answer and not a defect. Absent on a line written before the field.
   */
  durationMs?: number;
}

const logPeerOnRead = (r: PeerReadModelOnRead): void => {
  console.log(JSON.stringify({ router: 'peer-read-model', ...r }));
};

/** Why `on` read the directory, from what the read said and what the gates decided. */
export const peerDirectoryReasonOf = (
  read: { row: PeerCallTargetRowLike; kvError?: true },
  decision: PeerCallDecision,
): PeerDirectoryReason =>
  read.kvError
    ? 'kv-error'
    : decision.outcome === 'refused'
      ? 'refusal'
      : decision.outcome === 'recorded' || decision.environment !== null
        ? 'environment'
        : read.row.pinned === true
          ? 'pinned'
          : 'unpublished';

/**
 * One peer comparison, as `compare` logs it: the two DECISIONS, not the rows. Every comparison is
 * reported, agreements included, so a window of these lines says how much was compared and not
 * only what went wrong (`peerReadEvidence` judges them).
 *
 * - `agree`: the read model decides what the directory decided, or it holds no entry and the
 *   directory refuses (a refusal is never published, so `on` would ask the directory and refuse).
 * - `miss`: the directory dispatches and the read model holds no entry yet. `on` would ask the
 *   directory, which is right and slower. The first call of every key is one, since an answer is
 *   published only once asked for.
 * - `mismatch`: the read model holds an entry and decides otherwise. Within K-72's bound after a
 *   change that is the accepted staleness; a run longer than it is a defect.
 * - `error`: the read model could not be read (`on` would ask the directory).
 *
 * `path` is where the read model's answer came from: `memory` when this isolate held every entry
 * it read (a warm cache), `kv` when it read at least one from KV (a cold one).
 */
export interface PeerReadModelComparison {
  key: PeerCallKey;
  outcome: 'agree' | 'miss' | 'mismatch' | 'error';
  path: 'memory' | 'kv';
  /** When the comparison ran, ISO 8601, from the resolver's clock. */
  at: string;
  directory: PeerCallDecision;
  readModel: PeerCallDecision | undefined;
}

const logPeerComparison = (c: PeerReadModelComparison): void => {
  console.log(JSON.stringify({
    router: 'peer-read-model',
    ...c,
    directory: loggedPeerCallDecision(c.directory),
    ...(c.readModel === undefined ? {} : { readModel: loggedPeerCallDecision(c.readModel) }),
  }));
};

/**
 * Decide ONE peer call (#1706). Pure but for the single read, so the order of the gates is
 * readable in one place — and each is a refusal a test can name:
 *
 * 1. **The depth**, first: a chain already at the bound is refused before any read, so a loop
 *    costs one dispatch rather than a directory round trip per hop.
 * 2. **The caller declared this target** (`substrat.calls`). A version pushed before the
 *    declaration existed carries `null` and is unenforced, exactly as a pre-#303 `outbound` is.
 * 3. **The caller is who the platform says it is**: its scope record still names the vertical
 *    the dispatch ran as, in this tenant. Read here rather than taken from routing, so this
 *    path does not inherit #1713.
 * 4. **The caller is a live primary instance** — not suspended, archived, a fork or a preview —
 *    or the live scope of one of its app's named environments (D-83, #3530 step 5).
 * 5. **The target resolves** to exactly one live primary instance in the SAME tenant, by the
 *    kernel's one rule. Never guessed when a tenant runs two. A named environment's caller
 *    resolves to the same environment of the target app, or is refused: nothing but production
 *    calls production. A call that names a scope (`scopeId`, D-96) reaches that scope or is refused,
 *    with one refusal for every reason.
 * 6. **The target has a script to dispatch.**
 *
 * Gates 1 and 2 read only the dispatch parameters. Gates 3 to 6 read the directory's answer, which
 * with `readModel` may come from the routing read model (#3395 follow-up): there it is the
 * directory's own answer as published, at most about four minutes old (K-72's split), and only an
 * answer that dispatches is ever published — every refusal is the directory's, read at the call.
 * Gates 1 and 2 never read the read model. What the peer may then DO is the target's door (#1714).
 */
export function createPeerCallResolver(
  controlPlane: DurableObjectNamespace,
  readModel?: PeerReadModelOptions,
  /**
   * `recorded` (D-83, #3530): answer a named environment with no pair from the recording it was given
   * for the target app (`ENVIRONMENT_RECORDED_PEER_CALLS`). Off, such a caller is refused as before.
   */
  opts?: { recorded?: boolean },
): (
  caller: PeerCaller,
  target: string,
  scopeId?: string,
  personCall?: boolean,
  /**
   * Asked again: the target's copy answered that it is no longer the one served (`SCOPE_MOVED_HEADER`). What
   * the router's memory kept for the call is dropped first. A call as the app is then asked of the directory,
   * never of KV; a person's call reads published entries alone, as it always does. A call as the app whose
   * directory answer is already held, and taken by `reuse`, is answered from it without a read.
   */
  fresh?: boolean,
  reuse?: (decision: PeerCallDecision) => boolean,
) => Promise<PeerCallDecision> {
  // Per call, never held: a stub belongs to the request that created it (see above).
  // `explain` (#3707): only `on` asks the directory to say why it answers, so `compare`'s ask is unchanged.
  const directory = (publish: boolean, explain = false) => (k: PeerCallKey & { serving?: string }): Promise<PeerCallTargetRowLike> => {
    const cp = controlPlane.get(controlPlane.idFromName('control-plane')) as unknown as PeerCallReader;
    // `environments`: this resolver dispatches a named environment's pair as no install (D-83), so
    // it asks for the pair. A directory that predates it ignores the argument and refuses the caller.
    return cp.peerCallTarget(k.tenantId, k.callerScopeId, k.callerVertical, k.vertical, {
      ...(publish ? { publish: true } : {}),
      environments: true,
      ...(explain ? { explain: true } : {}),
      ...(opts?.recorded === true ? { recorded: true } : {}),
      ...(k.scopeId === undefined ? {} : { scopeId: k.scopeId }),
      ...(k.serving === undefined ? {} : { serving: k.serving }),
    });
  };
  const read = peerCallRead(directory, readModel);
  const readPerson = readModel && readModelPeerCallLookup({ ...readModel, memoryTtlMs: PERSON_PEER_MEMORY_TTL_MS }, 'person:');
  const readFresh = readModel && freshPeerCallRead({ cache: readModel.cache, directory: directory(true), ...(readModel.now ? { now: readModel.now } : {}) });
  return async (caller, target, scopeId, personCall, fresh, reuse) => {
    if (caller.depth >= PEER_CALL_DEPTH_MAX) {
      return { outcome: 'refused', code: 'forbidden', message: callDepthMessage(caller.depth) };
    }
    // D-89: a call naming a contract is admitted by the caller's binding for it, which the directory
    // reads (no binding reaches nothing), never by a `calls` entry: the caller names no app to declare.
    if (contractTargetOf(target) === null && !callsDeclares(caller.calls, target)) {
      return {
        outcome: 'refused',
        code: 'forbidden',
        message: undeclaredCallMessage(caller.vertical, target),
      };
    }
    const key: PeerCallKey = { tenantId: caller.tenantId, callerScopeId: caller.scopeId, callerVertical: caller.vertical, vertical: target, ...(scopeId === undefined ? {} : { scopeId }) };
    // D-96: only published routing facts can authorize a person call. Keep their short memory
    // lifetime separate from the regular peer cache, which can also contain directory answers.
    if (fresh === true && personCall === true && readModel) {
      const kvKey = peerCallKvKey(key);
      for (const k of [`answer:${kvKey}`, kvKey, `person:${kvKey}`]) readModel.cache.delete(k);
    }
    if (personCall === true) {
      const missKey = `person-miss:${peerCallKvKey(key)}`;
      const now = readModel?.now ?? Date.now;
      const began = now();
      const answer = readModel?.cache.get(missKey, now()) ? undefined : await readPerson?.(key).catch(() => undefined);
      const durationMs = Math.max(0, now() - began);
      if (!answer || answer.row === 'miss') {
        if (answer?.row === 'miss' && readModel) {
          // Recheck after the KV read so concurrent misses schedule at most one publication.
          const at = now();
          if (!readModel.cache.get(missKey, at)) {
            readModel.cache.set(missKey, true, at + PERSON_PEER_MEMORY_TTL_MS);
            readModel.waitUntil?.(Promise.resolve().then(() => directory(true)(key)).catch(() => undefined));
          }
        }
        return { outcome: 'refused', code: 'unavailable', message: `no published peer route is available for a person's call to '${target}'` };
      }
      const decision = peerCallDecisionOf(caller, target, answer.row, scopeId, false, true);
      try {
        (readModel?.observe ?? logPeerOnRead)({
          mode: 'on', key, source: answer.fromKv ? 'kv' : 'memory', outcome: decision.outcome,
          at: new Date(now()).toISOString(),
          durationMs,
        });
      } catch {
        // Telemetry must never fail a call.
      }
      return decision;
    }
    // D-96 (#3436): naming the install whose call it serves, of the app that made it. Asked of the
    // directory alone and never published: the answer is this call's, and the read model's key has no
    // place for it. Any other call reads as it always did. The app is matched by the peer spelling rule:
    // a pinned app serves as `<tenant>/<slug>` and is named by its bare slug. The directory judges the
    // name against the tenant's own slug, which is not known here.
    if (scopeId !== undefined && caller.serving?.scopeId === scopeId && servingNamed(caller.serving.vertical, target)) {
      const row = await directory(false)({ ...key, serving: scopeId });
      return peerCallDecisionOf(caller, target, row, scopeId, true);
    }
    if (fresh === true) {
      const taken = reuse ? (row: PeerCallTargetRowLike) => reuse(peerCallDecisionOf(caller, target, row, scopeId)) : undefined;
      return peerCallDecisionOf(caller, target, await (readFresh ? readFresh(key, taken) : directory(true)(key)), scopeId);
    }
    return read(key, (row) => peerCallDecisionOf(caller, target, row, scopeId));
  };
}

/** `registered` is the app the call names, by the peer spelling rule; the tenant prefix the directory checks. */
const servingNamed = (registered: string, target: string): boolean => {
  if (registered === target) return true;
  const [prefix, slug, ...rest] = registered.split('/');
  return !target.includes('/') && rest.length === 0 && Boolean(prefix) && slug === target;
};

/** The single read behind gates 3 to 6, by mode. `decide` is the gates, so `compare` compares decisions. */
function peerCallRead(
  directory: (publish: boolean, explain?: boolean) => (k: PeerCallKey) => Promise<PeerCallTargetRowLike>,
  opts: PeerReadModelOptions | undefined,
): (key: PeerCallKey, decide: (row: PeerCallTargetRowLike) => PeerCallDecision) => Promise<PeerCallDecision> {
  if (!opts) return async (key, decide) => decide(await directory(false)(key));
  const base = { kv: opts.kv, cache: opts.cache, ...(opts.now ? { now: opts.now } : {}) };
  if (opts.mode === 'on') {
    const read = readModelPeerCallRead({ ...base, directory: directory(true, true) });
    const observe = opts.observe ?? logPeerOnRead;
    const now = opts.now ?? Date.now;
    return async (key, decide) => {
      const began = now();
      const answer = await read(key);
      const durationMs = Math.max(0, now() - began);
      const decision = decide(answer.row);
      try {
        observe({
          mode: 'on',
          key,
          source: answer.source,
          outcome: decision.outcome,
          ...(answer.source === 'directory' ? { reason: peerDirectoryReasonOf(answer, decision) } : {}),
          at: new Date(now()).toISOString(),
          durationMs,
        });
      } catch {
        // Telemetry must never fail a call.
      }
      return decision;
    };
  }
  // `compare`: the directory serves. Unlike a route, an answer is published only once a router asked
  // for it, so this mode asks too — otherwise it would compare against an empty namespace forever.
  const fromModel = readModelPeerCallLookup(base);
  const report = opts.report ?? logPeerComparison;
  const now = opts.now ?? Date.now;
  return async (key, decide) => {
    const served = decide(await directory(true)(key));
    const compare = (async () => {
      const at = new Date(now()).toISOString();
      let modelled: { row: PeerCallTargetRowLike | 'miss'; fromKv: boolean };
      try {
        modelled = await fromModel(key);
      } catch {
        report({ key, outcome: 'error', path: 'kv', at, directory: served, readModel: undefined });
        return;
      }
      const path = modelled.fromKv ? 'kv' : 'memory';
      if (modelled.row === 'miss') {
        // Only a dispatch is published, so a miss beside a refusal is the agreement.
        report({ key, outcome: served.outcome === 'dispatch' ? 'miss' : 'agree', path, at, directory: served, readModel: undefined });
        return;
      }
      const readModel = decide(modelled.row);
      const same = JSON.stringify(readModel) === JSON.stringify(served);
      report({ key, outcome: same ? 'agree' : 'mismatch', path, at, directory: served, readModel });
    })();
    if (opts.waitUntil) opts.waitUntil(compare);
    else await compare;
    return served;
  };
}

/**
 * A sending broker's `subscribers`, read from the directory (K-74, `ControlPlaneDO.relaySubscribers`).
 * Always the directory: unlike a peer call's answer, nothing publishes it to the routing read model.
 * The stub is made per call, as `createPeerCallResolver`'s is.
 */
export function createRelaySubscribersReader(
  controlPlane: DurableObjectNamespace,
  opts?: { environments?: boolean },
): (tenantId: string, callerScopeId: string, callerVertical: string, type: string) => Promise<RelaySubscribersRow> {
  return async (tenantId, callerScopeId, callerVertical, type) => {
    const cp = controlPlane.get(controlPlane.idFromName('control-plane')) as unknown as RelaySubscribersReader;
    // D-83 (#3530): a named environment's caller is answered only for a router switched to relay between environments.
    return opts?.environments === true
      ? cp.relaySubscribers(tenantId, callerScopeId, callerVertical, type, { environments: true })
      : cp.relaySubscribers(tenantId, callerScopeId, callerVertical, type);
  };
}

/** The one method `createScopeLinkReader` needs from the control-plane DO, and what it reads of its row. */
interface ScopeRecordReader {
  getScopeRecord(
    tenantId: string,
    scopeId: string,
  ): Promise<{ parent_scope_id: string | null; vertical: string | null; status: string; serving_ref: string | null } | undefined>;
}

/** What a scope's directory record says about its link (#2995, K-64): its parent, its app, and where it runs. */
export interface ScopeLink {
  /** The scope this one is a child of; null for a scope that is nobody's child. */
  parentScopeId: string | null;
  vertical: string | null;
  status: string;
  /** The script the scope's data lives in; null for one dispatched per version. */
  servingRef: string | null;
}

/**
 * A scope's link, read from the directory (K-64): what the router judges a store call naming a child
 * of the dispatched scope by. Undefined for a scope the tenant does not hold. The stub is made per
 * call, as `createPeerCallResolver`'s is.
 */
export function createScopeLinkReader(
  controlPlane: DurableObjectNamespace,
): (tenantId: string, scopeId: string) => Promise<ScopeLink | undefined> {
  return async (tenantId, scopeId) => {
    const cp = controlPlane.get(controlPlane.idFromName('control-plane')) as unknown as ScopeRecordReader;
    const row = await cp.getScopeRecord(tenantId, scopeId);
    return row && { parentScopeId: row.parent_scope_id, vertical: row.vertical, status: row.status, servingRef: row.serving_ref };
  };
}

/** K-64 (#4187): what the router reads of a deployment's capability record. */
export interface DeploymentHostRecord {
  /** The app the record's upload was for. */
  readonly verticalSlug: string;
  /** sha256 of the platform host module the upload recorded; null for a release on its own entry. */
  readonly digest: string | null;
}

/** The one method `createDeploymentHostReader` needs from the control-plane DO. */
interface DeploymentHostReaderDo {
  deploymentPlatformHost(deploymentRef: string): Promise<DeploymentHostRecord | undefined>;
}

/**
 * K-64 (#4187): the platform host build the last upload of a script recorded, read from the directory:
 * what the router judges a store proof's confirmation by, for an app `STORE_PROOF_ATTESTED` names.
 * Undefined for a script with no record. The stub is made per call, as `createScopeLinkReader`'s is.
 */
export function createDeploymentHostReader(
  controlPlane: DurableObjectNamespace,
): (deploymentRef: string) => Promise<DeploymentHostRecord | undefined> {
  return async (deploymentRef) => {
    const cp = controlPlane.get(controlPlane.idFromName('control-plane')) as unknown as DeploymentHostReaderDo;
    const row = await cp.deploymentPlatformHost(deploymentRef);
    return row && { verticalSlug: row.verticalSlug, digest: row.digest };
  };
}

/**
 * The refusal a named environment earns when the target app has no environment it is paired with (D-83's
 * second position): an edge is bound per environment, and production's install is never answered in
 * its place. `pair` is the environment of the target app it is paired with: its own name, unless a person
 * paired it with another (`substrat environment pair`). Names the way to give the call a pair.
 */
export const unpairedEnvironmentMessage = (caller: string, target: string, environment: string, pair: string = environment): string =>
  `'${caller}' is calling from its environment '${environment}', and '${target}' has no environment ` +
  `'${pair}' in this tenant to answer it. An edge between two apps is bound per environment, ` +
  `and nothing but production calls production (D-83): name a pinned preview of '${target}' tagged ` +
  `'${pair}' as an environment (substrat environment add ${pair}), ` +
  (pair === environment ? '' : `pair '${environment}' with another of its environments (substrat environment pair), `) +
  `or call from production.`;

/** The directory's recording, parsed; null for none or one this code cannot read, which is refused as no pair. */
function recordingOf(raw: string | undefined): PeerRecording | null {
  if (raw === undefined) return null;
  try {
    const parsed = peerRecording.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Gates 3 to 6 over the directory's answer (or the read model's copy of it). */
function peerCallDecisionOf(caller: PeerCaller, target: string, row: PeerCallTargetRowLike, named?: string, serving = false, personCall = false): PeerCallDecision {
  if (row.caller.state === 'unknown') {
    return {
      outcome: 'refused',
      code: 'forbidden',
      message: `scope ${caller.scopeId} is not an instance of '${caller.vertical}' in this tenant`,
    };
  }
  if (row.caller.state === 'not-primary') {
    return { outcome: 'refused', code: 'forbidden', message: previewCallerMessage(caller.vertical) };
  }
  if (row.caller.state === 'inactive') {
    return {
      outcome: 'refused',
      code: 'forbidden',
      message:
        `'${caller.vertical}' may not call other apps from a ${row.caller.status ?? 'non-active'} ` +
        'scope — only a live primary instance acts as its app',
    };
  }
  // D-88: a held tenant's apps serve nothing, a call between two of them included (caller and target
  // are one tenant). Judged on the clock here, so the hold lapses at its instant with no write.
  if (isServingHeld(row.caller.heldUntil, Date.now())) {
    return { outcome: 'refused', code: 'unavailable', message: SERVING_HELD_DETAIL };
  }
  // K-63: the directory answers a call to the caller's people master this way when the tenant has not
  // bound which install that is. Before the
  // named-scope guard, so a call naming its master's scope is told what it lacks, not that no such scope exists.
  if (row.outcome === 'master-unbound') {
    return {
      outcome: 'refused',
      code: 'conflict',
      message: `'${caller.vertical}' takes its people from '${target}', and this tenant has not bound which install of it; ` +
        "choose its people master on this app's peers panel",
    };
  }
  // D-96: the scope the call named, or one refusal. Judged on the target the row holds, not on the row's
  // own word: a directory from before `scopeId` ignores it and answers the scope a call by name reaches.
  if (named !== undefined && (row.outcome !== 'resolved' || row.target?.scope_id !== named)) {
    return { outcome: 'refused', code: 'not_found', message: namedScopeRefusedMessage(target) };
  }
  // Ambiguity first: an ambiguous answer carries no target either, so testing for a missing
  // target before the count would report "not installed" for a tenant that runs two.
  if (row.outcome === 'ambiguous' && contractTargetOf(target) !== null) {
    return {
      outcome: 'refused',
      code: 'conflict',
      message:
        `this install's use of ${target} is bound to ${row.count} installs` +
        (row.boundTo?.length ? ` (${row.boundTo.join(', ')})` : '') +
        ' — a call cannot pick one; clear all but one of those bindings on its peers panel',
    };
  }
  if (row.outcome === 'ambiguous') {
    return {
      outcome: 'refused',
      code: 'conflict',
      message:
        `this tenant runs ${row.count} instances of '${target}' — a call cannot pick one; ` +
        'bind the instance first',
    };
  }
  if (row.outcome === 'bound-unavailable') {
    return {
      outcome: 'refused',
      code: 'conflict',
      message: `the bound instance of '${target}' is unavailable; rebind or clear this app's peer binding`,
    };
  }
  const environment = row.caller.environment ?? null;
  // D-83 (#3530): no pair, and a recording the environment was given for the target app: answered from
  // it. A directory hands one only to a resolver that asked, so this is reached only while switched on.
  const recording = environment !== null && row.outcome === 'not-installed' ? recordingOf(row.recorded) : null;
  if (environment !== null && recording !== null) {
    return { outcome: 'recorded', environment, pair: row.caller.pair ?? environment, vertical: target, recording };
  }
  if (environment !== null && (row.outcome !== 'resolved' || !row.target)) {
    return { outcome: 'refused', code: 'not_found', message: unpairedEnvironmentMessage(caller.vertical, target, environment, row.caller.pair ?? environment) };
  }
  if (row.outcome === 'not-installed' || !row.target) {
    return {
      outcome: 'refused',
      code: 'not_found',
      message: contractTargetOf(target) !== null
        ? `this install's use of ${target} is bound to no install in this tenant; it is bound when an app offering it is installed`
        : `app '${target}' is not installed in this tenant`,
    };
  }
  // A pinned caller's bare slug resolves to itself (#2252); a peer call names ANOTHER vertical.
  if (row.target.scope_id === caller.scopeId) {
    return { outcome: 'refused', code: 'forbidden', message: `'${caller.vertical}' cannot peer-call itself` };
  }
  if (!row.target.deployment_ref) {
    return {
      outcome: 'refused',
      code: 'unavailable',
      message: `app '${target}' has no deployed version in this tenant`,
    };
  }
  return {
    outcome: 'dispatch',
    tenantId: row.target.tenant_id,
    scopeId: row.target.scope_id,
    vertical: row.target.vertical ?? target,
    callerTenantSlug: row.caller.tenantSlug ?? null,
    deploymentRef: row.target.deployment_ref,
    outboundHosts: jsonList(row.target.outbound_json),
    calls: jsonList(row.target.calls_json),
    depth: caller.depth + 1,
    environment,
    ...(environment === null ? {} : { targetEnvironment: row.caller.pair ?? environment, callerReach: row.caller.reach ?? 'none' }),
    // Only for a call the resolver asked as serving: a row is never trusted to widen a call on its own.
    ...(serving && row.asks === 'person' ? { asks: 'person' as const } : {}),
    ...(row.oneOwner === true ? { oneOwner: true as const } : {}),
    ...(personCall && row.boundHost === true ? { boundHost: true as const } : {}),
    // D-89: a call naming a contract dispatches only a member the target offers; one by name maps nothing.
    ...(contractTargetOf(target) !== null ? { operations: { ...(row.operations ?? {}) } } : {}),
  };
}

export type { RelaySubscribersRow } from './relay-subscribers.js';
