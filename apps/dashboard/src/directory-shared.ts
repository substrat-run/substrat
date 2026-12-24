/**
 * Phase 6 of the dashboard directory's retirement (#1343): the cut-over. Under `DASHBOARD_DIRECTORY=shared`
 * the shared directory decides who a login is, which team it may enter and whether that team is open,
 * with a fallback to the dashboard's own directory, which stays a rollback target.
 *
 * It is a directory stub, as the shadow is (`directory-shadow.ts`): the dashboard's host calls it as it
 * calls its own binding, and every call it does not name below goes to the local directory unchanged —
 * the dashboard scope's row, its role definitions, tuples and entitlements, its connections and its
 * lifecycle stay there (constraint 2, phase 2c).
 *
 * **Reads.** A login's teams (`identityMemberships`) are the shared directory's. A shared membership is
 * used when its team is active and the scope its link names confirms it: the dashboard has no scope row
 * in the shared directory, so the link's own scope (`linkScopeId`) is asked, in the dashboard's own scope
 * namespace, whether its `provisioned_for` receipt names the team. Only the dashboard provisions into that
 * namespace, so a scope there with the team's receipt is the team's dashboard scope; an empty object
 * answers no receipt and is refused. A team the shared side holds but has closed (suspended, deleting,
 * reaped) is closed: it is never taken from local. `resolveIdentity`, `identityTenants` and `getTenant`
 * follow the same rule.
 *
 * **The fallback.** For a team the shared side has no usable membership of — no link, a link naming no
 * scope, a scope that does not confirm — local's membership is used when local has an active one, the
 * shared side holds no closed tenant of that id, and the shared side never unlinked that principal in that
 * team (#5136 review). A principal is minted for one membership and never linked again once it leaves, so
 * a shared `unlinkIdentity` admin row naming it is a removal made there (the control plane's offboarding
 * route, a team's deletion, this stub's own shared half), never a link that has not been copied yet, and
 * local's copy of it is not used. One `dashboard.directory-fallback` line names the read and the reason,
 * never a login, team or principal, at most once a minute per isolate for the same read, reason and team.
 * A shared read that fails is not a reason to fall back: the request fails, so an outage never re-opens a
 * team the shared side has paused.
 *
 * **Admission** (`scopeAccessRefusal`): the shared tenant's status, cached per isolate for at most
 * {@link STATUS_TTL_MS}, then the scope's receipt, then local's own refusal, which still reads the scope's
 * row (its lifecycle, a failed migration) until 7a. A team the shared side does not hold is admitted by
 * local alone, as a fallback.
 *
 * **Writes of the team's record** (its tenant, name, orgs and identity links) are written to local first
 * and then to the shared directory's own object, never through a host, and the call fails unless both
 * take it. Local first is what makes the fallback safe: local never holds a link the shared side has lost
 * through the dashboard, so a removal never comes back through it, and local always holds every grant the
 * shared side does, so selecting `local` again loses none. A request cut between the halves leaves local
 * ahead: a grant is found by the fallback and copied forward by phase 4's sweep; a removal leaves the
 * person linked on the shared side, the request failed and the removal is asked again. A team's status
 * is written by the doors that own it (a deletion ends the shared tenant through the control plane's API
 * first), never copied: a status written straight into the shared object would arm its reap.
 */
import { substratError, toWireFailure } from '@substrat-run/contracts';

/** How long a shared tenant's status is trusted for admission (the brief's Decisions: 60 seconds). */
export const STATUS_TTL_MS = 60_000;

/** Entries past this are dropped wholesale: a bound, not a policy. */
const MEMO_MAX = 1_000;

/** The team-record writes the shared side takes, after local. A status write is not among them. */
const RECORD_WRITES = new Set(['createTenant', 'setTenantName', 'insertOrg', 'linkIdentityAndAudit', 'unlinkIdentityAndAudit']);

/** How often one fallback (read, reason, team) is logged per isolate. */
export const FALLBACK_LOG_EVERY_MS = 60_000;

/** The shared admin log is read a page at a time, for the unlinks of one team. */
const UNLINK_PAGE = 200;

/** Why local answered for a team: the shared side had no usable membership of it. */
export type FallbackReason = 'no-shared-membership' | 'no-link-scope' | 'scope-unconfirmed' | 'no-shared-tenant';

/** What this isolate has learned of the shared side, kept across requests. */
export interface SharedModeMemo {
  /** A tenant's shared status, `null` when the shared side holds no such tenant, until `until`. */
  status: Map<string, { status: string | null; until: number }>;
  /** `scope\ntenant` pairs whose receipt confirmed: a scope's tenant never changes. */
  receipts: Set<string>;
  /** Login pools the shared side admits a link into, as `provider\ntenant`. */
  pools: Set<string>;
  /** `tenant\nprincipal` pairs the shared side has unlinked: a removal is never undone for a principal. */
  unlinked: Set<string>;
  /** When each fallback (read, reason, team) may be logged again. */
  logged: Map<string, number>;
}

export const newSharedModeMemo = (): SharedModeMemo => ({
  status: new Map(),
  receipts: new Set(),
  pools: new Set(),
  unlinked: new Set(),
  logged: new Map(),
});

export interface SharedModeDeps {
  /** The verdict the scope's own storage gives `tenantId` (`ScopeDO.admission`): `recorded` when its receipt names it. */
  receipt(scopeId: string, tenantId: string): Promise<string>;
  /** The dashboard's vertical, which a confirmed landing scope is answered as. */
  vertical: string;
  memo: SharedModeMemo;
  now(): number;
  log(line: Record<string, unknown>): void;
}

type AnyStub = Record<string, (...args: unknown[]) => Promise<unknown>>;
type Reply = { value?: unknown; failure?: unknown };
type Tenantish = { id: string; status: string } | undefined | null;
type RawMembership = {
  tenant: { id: string; status: string };
  principal: string;
  scope: { id: string; vertical: string | null; status: string } | null;
  linkScopeId?: string | null;
};
type MembershipsRead = { topology: string | null; memberships: RawMembership[] };
type Resolved = { principal: string; scopeId: string | null } | undefined;

function bounded<T>(c: Map<string, T> | Set<string>): void {
  if (c.size >= MEMO_MAX) c.clear();
}

/**
 * The stub the dashboard's host takes as its directory under `shared`. `local` is the dashboard's own
 * directory object, `shared` the shared directory's (`SHARED_CONTROL_PLANE`).
 */
export function sharedModeStub(localStub: unknown, sharedStub: unknown, deps: SharedModeDeps): unknown {
  const local = localStub as AnyStub;
  const shared = sharedStub as AnyStub;
  const { memo } = deps;
  const fellBack = (read: string, reason: FallbackReason, team: string) => {
    const key = `${read}\n${reason}\n${team}`;
    if ((memo.logged.get(key) ?? 0) > deps.now()) return;
    bounded(memo.logged);
    memo.logged.set(key, deps.now() + FALLBACK_LOG_EVERY_MS);
    deps.log({ event: 'dashboard.directory-fallback', read, reason });
  };

  /** The shared tenant's status, cached; `null` when it holds none. A failed read throws: no fallback on an outage. */
  const sharedStatus = async (tenantId: string): Promise<string | null> => {
    const hit = memo.status.get(tenantId);
    if (hit && hit.until > deps.now()) return hit.status;
    const t = (await shared.getTenant!(tenantId)) as Tenantish;
    bounded(memo.status);
    memo.status.set(tenantId, { status: t?.status ?? null, until: deps.now() + STATUS_TTL_MS });
    return t?.status ?? null;
  };
  /** Whether the shared side has ever unlinked `principal` in the team: its admin log names it. */
  const unlinkedOnShared = async (tenantId: string, principal: string): Promise<boolean> => {
    const key = `${tenantId}\n${principal}`;
    if (memo.unlinked.has(key)) return true;
    let cursor: string | undefined;
    do {
      const rows = (await shared.auditLog!({
        tenantId,
        action: ['unlinkIdentity'],
        limit: UNLINK_PAGE,
        ...(cursor === undefined ? {} : { cursor }),
      })) as { id: string; before: unknown }[];
      if (rows.some((r) => (r.before as { principal?: unknown } | null)?.principal === principal)) {
        bounded(memo.unlinked);
        memo.unlinked.add(key);
        return true;
      }
      cursor = rows.length === UNLINK_PAGE ? rows[rows.length - 1]!.id : undefined;
    } while (cursor !== undefined);
    return false;
  };
  /**
   * Whether local may answer for `principal` in the team: the shared side holds no closed tenant of that
   * id, and never removed that principal there.
   */
  const mayFallBack = async (tenantId: string, principal: string): Promise<boolean> => {
    const status = await sharedStatus(tenantId);
    if (status !== null && status !== 'active') return false;
    return !(await unlinkedOnShared(tenantId, principal));
  };
  /** Whether the scope's own receipt names the team. */
  const confirmed = async (scopeId: string, tenantId: string): Promise<boolean> => {
    const key = `${scopeId}\n${tenantId}`;
    if (memo.receipts.has(key)) return true;
    if ((await deps.receipt(scopeId, tenantId)) !== 'recorded') return false;
    bounded(memo.receipts);
    memo.receipts.add(key);
    return true;
  };

  const handlers: Record<string, (...args: unknown[]) => Promise<unknown>> = {
    async identityMemberships(provider, externalId, access) {
      const [s, l] = (await Promise.all([
        // Never asks the shared directory to publish the login's teams into the router's read model.
        shared.identityMemberships!(provider, externalId, { ...(access as object), publish: false, linkScope: true }),
        local.identityMemberships!(provider, externalId, access),
      ])) as [MembershipsRead, MembershipsRead];
      const out: RawMembership[] = [];
      // Teams the shared side has decided: landed, or closed. Local never answers for one of them.
      const decided = new Set<string>();
      const unusable = new Map<string, FallbackReason>();
      for (const m of s.topology === 'central' ? s.memberships : []) {
        const team = m.tenant.id;
        if (m.tenant.status !== 'active') {
          out.push({ tenant: m.tenant, principal: m.principal, scope: null });
          decided.add(team);
          continue;
        }
        const scope = m.linkScopeId;
        if (typeof scope !== 'string') unusable.set(team, 'no-link-scope');
        else if (!(await confirmed(scope, team))) unusable.set(team, 'scope-unconfirmed');
        else {
          out.push({ tenant: m.tenant, principal: m.principal, scope: { id: scope, vertical: deps.vertical, status: 'active' } });
          decided.add(team);
        }
      }
      for (const m of l.memberships) {
        const team = m.tenant.id;
        if (decided.has(team) || m.tenant.status !== 'active' || !(await mayFallBack(team, m.principal))) continue;
        out.push(m);
        fellBack('identityMemberships', unusable.get(team) ?? 'no-shared-membership', team);
      }
      return { topology: s.topology === 'central' ? 'central' : l.topology, memberships: out };
    },

    async resolveIdentity(tenantId, provider, externalId) {
      const team = tenantId as string;
      const s = (await shared.resolveIdentity!(tenantId, provider, externalId)) as Resolved;
      let reason: FallbackReason = 'no-shared-membership';
      if (s) {
        if (s.scopeId !== null && (await confirmed(s.scopeId, team))) return s;
        reason = s.scopeId === null ? 'no-link-scope' : 'scope-unconfirmed';
      }
      const l = (await local.resolveIdentity!(tenantId, provider, externalId)) as Resolved;
      if (!l || !(await mayFallBack(team, l.principal))) return undefined;
      fellBack('resolveIdentity', reason, team);
      return l;
    },

    async identityTenants(provider, externalId) {
      const [s, l] = (await Promise.all([
        shared.identityTenants!(provider, externalId),
        local.identityTenants!(provider, externalId),
      ])) as [string[], string[]];
      const out = [...s];
      for (const team of l) {
        if (s.includes(team)) continue;
        // The list names no principal: the login's own link in that team says who it would be.
        const who = (await local.resolveIdentity!(team, provider, externalId)) as Resolved;
        if (!who || !(await mayFallBack(team, who.principal))) continue;
        out.push(team);
        fellBack('identityTenants', 'no-shared-membership', team);
      }
      return out;
    },

    async getTenant(tenantId) {
      const s = (await shared.getTenant!(tenantId)) as Tenantish;
      if (s) {
        bounded(memo.status);
        memo.status.set(tenantId as string, { status: s.status, until: deps.now() + STATUS_TTL_MS });
        return s;
      }
      const l = (await local.getTenant!(tenantId)) as Tenantish;
      if (l) fellBack('getTenant', 'no-shared-tenant', tenantId as string);
      return l;
    },

    async scopeAccessRefusal(tenantId, scopeId) {
      const team = tenantId as string;
      const status = await sharedStatus(team);
      if (status === null) {
        fellBack('scopeAccessRefusal', 'no-shared-tenant', team);
        return local.scopeAccessRefusal!(tenantId, scopeId);
      }
      if (status !== 'active') {
        return { code: 'conflict', message: `tenant not active (status: ${status}): ${team}`, reason: 'scope_not_active' };
      }
      if (!(await confirmed(scopeId as string, team))) {
        return { code: 'not_found', message: `unknown scope for tenant: (${team}, ${scopeId as string})` };
      }
      // The scope's own row still says whether it is live, and why not, until 7a.
      return local.scopeAccessRefusal!(tenantId, scopeId);
    },

    async reply(method, args) {
      const name = method as string;
      const list = args as unknown[];
      if (name === 'setTenantStatus') memo.status.delete(list[0] as string);
      if (!RECORD_WRITES.has(name)) return local.reply!(method, args);
      // A link the shared side would refuse for its pool is refused before local takes it.
      if (name === 'linkIdentityAndAudit') {
        const refused = await poolRefusal(list[0] as string, list[3] as string);
        if (refused) return { failure: toWireFailure(substratError('conflict', refused)) };
      }
      // Local first: the fallback never holds a link the shared side lost, and holds every grant it has.
      const l = (await local.reply!(method, args)) as Reply;
      if (l.failure) return l;
      const s = (await shared.reply!(method, args)) as Reply;
      // The shared side refused: the call fails, and local is ahead by one write, as after a cut request.
      return s.failure ? s : l;
    },
  };

  /** Refuse a shared link into a pool the shared host would refuse, as its `linkIdentity` does. */
  async function poolRefusal(provider: string, tenantId: string): Promise<string | null> {
    const key = `${provider}\n${tenantId}`;
    if (memo.pools.has(key)) return null;
    const pool = (await shared.readPool!(provider)) as { topology: string; tenant_id: string | null } | undefined;
    if (!pool) return `identity pool '${provider}' is not registered in the shared directory`;
    if (pool.topology === 'tenant-bound' && pool.tenant_id !== tenantId) {
      return `identity pool '${provider}' is bound to another tenant in the shared directory`;
    }
    bounded(memo.pools);
    memo.pools.add(key);
    return null;
  }

  return new Proxy(local, {
    get(target, key) {
      if (typeof key !== 'string' || key === 'then') return Reflect.get(target, key);
      const own = handlers[key];
      if (own) return own;
      // Called through an arrow on the real stub, never a bound reference: a stub's member is a remote call.
      return (...args: unknown[]) => target[key]!(...args);
    },
  });
}
