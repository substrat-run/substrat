/**
 * Phase 3 of the dashboard directory's retirement (#1343): the directory the dashboard's host is
 * handed, and the shadow read that compares the team's record with the shared directory's.
 *
 * `DASHBOARD_DIRECTORY` selects it. Unset or `local` (the default) hands the host the dashboard's
 * own `CONTROL_PLANE` binding, the same object as before. `shadow` also reads the shared directory
 * for a sample of the reads that decide who a login is and which team it may enter, compares, and
 * logs one `dashboard.directory-shadow` line per compared read naming the read and the outcome,
 * never a login, team or principal. The local answer is always the one returned: nothing decides
 * on the shadow. Any other value refuses, so a deployment never believes it runs a mode it does not.
 *
 * What is compared is the team's record, the part that moves to the tenant's directory object
 * through the shared directory (the brief's constraint 1). Permission reads are never shadowed: the
 * dashboard's roles, tuples and entitlements stay with the dashboard scope and are not in the shared
 * directory to compare with (constraint 2). Scope admission is compared as the rule the shared side
 * will decide it by, the team's tenant status, since the dashboard scope has no shared row.
 *
 * The shared directory is one Durable Object, so the shadow is sampled (`DASHBOARD_DIRECTORY_SHADOW_RATE`,
 * a fraction of the shadowed reads, none unless set) and bounded in time: a shared read slower than
 * `SHADOW_TIMEOUT_MS` is logged `slow` and the request goes on with the local answer. Its binding is
 * optional and not in `wrangler.jsonc` until the owner adds it; `shadow` without it, or without a
 * rate, shadows nothing and says so once per isolate.
 */

import { newSharedModeMemo, sharedModeStub, type SharedModeDeps, type SharedModeMemo } from './directory-shared.js';

/** The dashboard's vertical: a scope the shared side lands a login in is answered as running it. */
const DASHBOARD_VERTICAL = 'dashboard';

/** The reads the shadow compares: the stub methods behind login, team selection and scope admission. */
export const SHADOWED_READS = ['getTenant', 'resolveIdentity', 'identityMemberships', 'identityTenants', 'scopeAccessRefusal'] as const;
export type ShadowedRead = (typeof SHADOWED_READS)[number];

/**
 * One compared read. `missing`: local has it, shared does not. `extra`: shared has it, local does not.
 * `conflicting`: both have it and disagree (a different principal, status or name).
 * `unreachable`: the shared read failed. `slow`: it did not answer within the bound.
 */
export type ShadowOutcome = 'same' | 'missing' | 'extra' | 'conflicting' | 'unreachable' | 'slow';

/** The bound on a shadowed shared read; the request waits at most this long beyond its local read. */
export const SHADOW_TIMEOUT_MS = 250;

export interface DirectoryEnv {
  CONTROL_PLANE: DurableObjectNamespace;
  /** The control plane's directory, through a direct binding the owner adds. Optional; absent shadows nothing. */
  SHARED_CONTROL_PLANE?: DurableObjectNamespace;
  /** `local` (the default), `shadow`, or `shared` (phase 6, `directory-shared.ts`). */
  DASHBOARD_DIRECTORY?: string;
  /** Phase 4's copy; `shared` refuses unless it is `on`, so the shared side keeps up with local. */
  DASHBOARD_TEAM_RECORD_COPY?: string;
  /** The dashboard's scope namespace, where `shared` asks a landing scope for its receipt. */
  SCOPE?: DurableObjectNamespace;
  /** The fraction of shadowed reads compared, in (0, 1]. Unset or anything else: none. */
  DASHBOARD_DIRECTORY_SHADOW_RATE?: string;
}

export interface ShadowDeps {
  /** A number in [0, 1), for sampling. */
  random?: () => number;
  log?: (line: Record<string, unknown>) => void;
  timeoutMs?: number;
  /** `shared` only: what this isolate keeps of the shared side (statuses, receipts), and its clock. */
  memo?: SharedModeMemo;
  now?: () => number;
}

/** The isolate's own memo for `shared`: statuses expire by {@link STATUS_TTL_MS}, receipts never change. */
const isolateMemo = newSharedModeMemo();

type Membership = { tenant: { id: string }; principal: string };
type Tenantish = { status: string; name: string } | undefined | null;

/**
 * A team's status as the shadow compares it. `deleting` and `reaped` are one meaning, closed for good:
 * the dashboard's own directory never reaps, so a deleted team stays `deleting` there while the
 * platform's tenant ends as `reaped`, and both refuse every login and every scope. They are not a
 * conflict. A tenant the platform still holds `active` after the dashboard closed it is one.
 */
function statusMeaning(status: string): string {
  return status === 'reaped' ? 'deleting' : status;
}

/** A set comparison by key, with a value that must agree. */
function compareKeyed(local: Map<string, string>, shared: Map<string, string>): ShadowOutcome {
  let missing = false;
  for (const [k, v] of local) {
    const s = shared.get(k);
    if (s === undefined) missing = true;
    else if (s !== v) return 'conflicting';
  }
  if (missing) return 'missing';
  for (const k of shared.keys()) if (!local.has(k)) return 'extra';
  return 'same';
}

/** Absent on one side or both, before the values are compared. */
function presence(local: unknown, shared: unknown): ShadowOutcome | null {
  const l = local !== undefined && local !== null;
  const s = shared !== undefined && shared !== null;
  if (!l && !s) return 'same';
  if (l && !s) return 'missing';
  if (!l && s) return 'extra';
  return null;
}

/**
 * Compare one read's local and shared answers. For `scopeAccessRefusal` both answers are the team's
 * tenant row, the local one and the shared one, compared by presence and status only: the shared side
 * will admit the dashboard scope on its tenant status, and a local refusal about the scope itself (an
 * unknown scope, one under another tenant, a failed migration, a scope not active yet) is something
 * the shared tenant row cannot speak to, so it is never compared.
 */
export function compareShadow(read: ShadowedRead, local: unknown, shared: unknown): ShadowOutcome {
  switch (read) {
    case 'getTenant': {
      // The team's record is its status and name. The slug is not compared: the first writer of the
      // shared row picks it (an app install writes `t-<id tail>`, the mirror the team's own slug), and
      // nothing re-syncs it, so it differs by construction and says nothing about drift.
      const p = presence(local, shared);
      if (p) return p;
      const [l, s] = [local as NonNullable<Tenantish>, shared as NonNullable<Tenantish>];
      return statusMeaning(l.status) === statusMeaning(s.status) && l.name === s.name ? 'same' : 'conflicting';
    }
    case 'resolveIdentity': {
      // The landing scope is not compared: the same principal sends the person to the same place.
      const p = presence(local, shared);
      if (p) return p;
      return (local as { principal: string }).principal === (shared as { principal: string }).principal ? 'same' : 'conflicting';
    }
    case 'identityMemberships': {
      const of = (r: unknown) => new Map(((r as { memberships?: Membership[] } | undefined)?.memberships ?? []).map((m) => [m.tenant.id, m.principal]));
      return compareKeyed(of(local), of(shared));
    }
    case 'identityTenants': {
      const of = (r: unknown) => new Map(((r as string[] | undefined) ?? []).map((t) => [t, t]));
      return compareKeyed(of(local), of(shared));
    }
    case 'scopeAccessRefusal': {
      const p = presence(local, shared);
      if (p) return p;
      return statusMeaning((local as NonNullable<Tenantish>).status) === statusMeaning((shared as NonNullable<Tenantish>).status) ? 'same' : 'conflicting';
    }
  }
}

/** `DASHBOARD_DIRECTORY_SHADOW_RATE` as a fraction in (0, 1], or 0. */
export function shadowRate(raw: string | undefined): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isFinite(n) && n > 0 ? Math.min(n, 1) : 0;
}

const inertSaid = new Set<string>();

/**
 * The namespace the dashboard's host takes as its directory. `local` is the binding itself. `shadow`
 * with a rate and the shared binding is a namespace whose stub answers every call from the local
 * directory, and also asks the shared directory a sample of the shadowed reads.
 */
export function directoryFor(env: DirectoryEnv, deps: ShadowDeps = {}): DurableObjectNamespace {
  const mode = env.DASHBOARD_DIRECTORY?.trim() || 'local';
  if (mode === 'local') return env.CONTROL_PLANE;
  const log = deps.log ?? ((line) => console.log(JSON.stringify(line)));
  if (mode === 'shared') return sharedDirectory(env, deps, log);
  if (mode !== 'shadow') {
    throw new Error(`DASHBOARD_DIRECTORY='${mode}' is not a directory mode this deployment has (local, shadow, shared)`);
  }
  const rate = shadowRate(env.DASHBOARD_DIRECTORY_SHADOW_RATE);
  const shared = env.SHARED_CONTROL_PLANE;
  if (!shared || rate === 0) {
    const reason = !shared ? 'the shared directory is not bound' : 'no shadow rate is set';
    if (!inertSaid.has(reason)) {
      inertSaid.add(reason);
      log({ event: 'dashboard.directory-shadow.inert', reason });
    }
    return env.CONTROL_PLANE;
  }
  const local = env.CONTROL_PLANE;
  const random = deps.random ?? Math.random;
  const timeoutMs = deps.timeoutMs ?? SHADOW_TIMEOUT_MS;
  return {
    idFromName: (name: string) => local.idFromName(name),
    get: (id: DurableObjectId) => shadowedStub(local.get(id), shared.get(shared.idFromName('control-plane')), { random, rate, timeoutMs, log }),
  } as unknown as DurableObjectNamespace;
}

/**
 * Phase 6: the namespace whose stub lets the shared directory decide (`directory-shared.ts`). Refuses
 * where what it rests on is missing, so a deployment never runs a cut-over it cannot hold: the shared
 * binding, and phase 4's copy, which keeps the shared side caught up with every local write made before
 * the switch and repairs a write cut between its two halves.
 */
function sharedDirectory(env: DirectoryEnv, deps: ShadowDeps, log: (line: Record<string, unknown>) => void): DurableObjectNamespace {
  const shared = env.SHARED_CONTROL_PLANE;
  const scopes = env.SCOPE;
  if (!shared || !scopes) throw new Error(`DASHBOARD_DIRECTORY='shared' needs ${!shared ? 'SHARED_CONTROL_PLANE' : 'SCOPE'} bound`);
  if (env.DASHBOARD_TEAM_RECORD_COPY !== 'on') {
    throw new Error("DASHBOARD_DIRECTORY='shared' needs DASHBOARD_TEAM_RECORD_COPY='on' (phase 4 running)");
  }
  const local = env.CONTROL_PLANE;
  const sharedDeps: SharedModeDeps = {
    // Read without migrating: an id nothing provisioned answers `unknown` and stays empty.
    receipt: async (scope, tenant) =>
      ((await (scopes.get(scopes.idFromName(scope)) as unknown as { admission(t: string): Promise<{ verdict: string }> }).admission(tenant)).verdict),
    vertical: DASHBOARD_VERTICAL,
    memo: deps.memo ?? isolateMemo,
    now: deps.now ?? Date.now,
    log,
  };
  return {
    idFromName: (name: string) => local.idFromName(name),
    get: (id: DurableObjectId) => sharedModeStub(local.get(id), shared.get(shared.idFromName('control-plane')), sharedDeps),
  } as unknown as DurableObjectNamespace;
}

type AnyStub = Record<string, (...args: unknown[]) => unknown>;

/** The shared call a shadowed read makes: the same read, except where the rule or a side effect differs. */
function sharedCall(read: ShadowedRead, shared: AnyStub, args: unknown[]): Promise<unknown> {
  if (read === 'scopeAccessRefusal') return Promise.resolve(shared.getTenant!(args[0]));
  if (read === 'identityMemberships') {
    // Never asks the shared directory to publish the login's teams into the router's read model.
    const [provider, externalId, access] = args as [string, string, Record<string, unknown>];
    return Promise.resolve(shared.identityMemberships!(provider, externalId, { ...access, publish: false }));
  }
  return Promise.resolve(shared[read]!(...args));
}

function shadowedStub(
  localStub: unknown,
  sharedStub: unknown,
  opts: { random: () => number; rate: number; timeoutMs: number; log: (line: Record<string, unknown>) => void },
): unknown {
  const local = localStub as AnyStub;
  const shared = sharedStub as AnyStub;
  const shadowed = new Set<string>(SHADOWED_READS);
  return new Proxy(local, {
    get(target, key) {
      if (typeof key !== 'string' || key === 'then') return Reflect.get(target, key);
      // Called through an arrow on the real stub, never a bound reference: a stub's member is a remote call.
      if (!shadowed.has(key) || opts.random() >= opts.rate) return (...args: unknown[]) => target[key]!(...args);
      return async (...args: unknown[]) => {
        const read = key as ShadowedRead;
        const asked = sharedCall(read, shared, args).then(
          (value) => ({ value }),
          () => ({ failed: true as const }),
        );
        // Scope admission is compared as the tenant row on both sides, so the local row is read beside it.
        const localTenant = read === 'scopeAccessRefusal'
          ? Promise.resolve(target.getTenant!(args[0])).then((value) => ({ value }), () => ({ failed: true as const }))
          : null;
        const answer = await target[key]!(...args);
        const compared = localTenant ? await localTenant : { value: answer };
        // The local tenant read failed: there is nothing to compare, and the request keeps its answer.
        if ('failed' in compared) return answer;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const bound = new Promise<{ slow: true }>((resolve) => { timer = setTimeout(() => resolve({ slow: true }), opts.timeoutMs); });
        const got = await Promise.race([asked, bound]);
        if (timer !== undefined) clearTimeout(timer);
        const outcome: ShadowOutcome =
          'slow' in got ? 'slow' : 'failed' in got ? 'unreachable' : compareShadow(read, compared.value, got.value);
        opts.log({ event: 'dashboard.directory-shadow', read, outcome });
        return answer;
      };
    },
  });
}
