/**
 * Phase 4 of the dashboard directory's retirement (#1343): a continuous copy of each team's record,
 * from the dashboard's own directory into the shared one.
 *
 * The team's record only: the tenant with its name and status, its people's identity links, and its
 * orgs. Never its role definitions, tuples or entitlements, which stay with the dashboard scope
 * (constraint 2), never its GitHub connections (phase 2c), and never the dashboard scope's row, which
 * the shared directory does not hold: every link is copied naming the team's dashboard scope instead,
 * the only place a login's landing scope can come from once the shared side decides (phase 6). The
 * {@link TeamRecordDirectory} port has no method for anything else, so the copy cannot write it.
 *
 * Local decides until phase 6, so the copy writes local's record forward, and it fails closed:
 *
 * - **Only an active team is written** (#5086 review). A team that is not active on either side (being
 *   deleted, suspended, reaped) gets no new row, and the local status is read again before each write,
 *   so a team that starts closing while a copy runs gets none from then on.
 * - **A status is reported, never written.** The shared tenant's status also governs the team's apps,
 *   and a status written straight into the shared directory's object skips what its host does beside
 *   it: entering `deleting` there arms the reap of the tenant, apps included. The paths that already
 *   move it (a team's deletion through the control plane's API, staff) keep it; the copy reports a
 *   difference for phase 5. A shared `reaped` tenant is a tombstone, never written to again; a local
 *   `reaped` team is reported, never copied. A team closed locally whose tenant the shared side lacks
 *   is reported, never created, since a tenant is created `active`.
 * - **A conflict is reported, never overwritten**: a link whose login another principal holds, a link
 *   held for another scope, an org whose slug or name differs, a write the shared side refuses.
 * - **A row only the shared side holds is reported, never deleted**: the builder plane writes some.
 *   One exception (#5136 review): a shared link that names the team's dashboard scope, for a person local
 *   holds no link of, is taken back. Only the dashboard names its own scope on a link, so that link is a
 *   member the dashboard removed whose shared unlink did not land (the removal's unlink is best-effort
 *   under `local`), and left there it would land the person once the shared side decides (phase 6). Local
 *   is read again right before the take, and a person it holds again is left alone. The full sweep does it,
 *   never a per-request copy.
 * - **A link is copied only into a pool that admits it**, by the rule the shared host applies: a
 *   registered pool, and a tenant-bound one only for its own tenant.
 * - **A removed member is never linked again** (#5086 review). Every link write reads the link locally
 *   right before it, and skips one that is gone; and reads the person locally right after it, and takes
 *   the person's shared links back when they hold none. A removal unlinks locally before it unlinks on
 *   the shared side (`removeMemberIn`), so a write that lands after the shared unlink is read as gone
 *   and undone, and one that lands before it is removed by that unlink. A per-request copy writes the
 *   caller's own link only (`only`), as the `/api/me` mirror it replaces did.
 * - **A scopeless shared link is given the dashboard scope**: the `/api/me` mirror wrote them. The
 *   shared directory names it in one statement (`scopeIdentityLink`), changing only a link held for the
 *   same person with no scope, so the link is never absent while it moves. A link naming another scope
 *   is reported, never moved.
 *
 * The plan is a pure function of the two records ({@link planTeamRecordCopy}), so a second copy of an
 * unchanged team plans nothing, and a dry run reports exactly what a copy would write.
 */
import { orgId, principalId, scopeId, substratError, tenantId, type PlatformActorId, type TenantStatus } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

/** A login's link to a principal, as both directories hold it. */
export interface CopiedLink {
  provider: string;
  externalId: string;
  principal: string;
  scopeId: string | null;
}

/** One team's record, as the copy reads it from either directory. */
export interface TeamRecord {
  tenant: { id: string; slug: string; name: string; status: TenantStatus };
  links: readonly CopiedLink[];
  orgs: readonly { id: string; slug: string; name: string }[];
}

/**
 * The shared directory, as the copy reaches it: the team's record and nothing else. The dashboard binds
 * it to the shared directory object's own methods (`SHARED_CONTROL_PLANE`), not to a host, so a write
 * fans out into no scope from the dashboard's script.
 */
export interface TeamRecordDirectory {
  tenant(id: string): Promise<TeamRecord['tenant'] | undefined>;
  links(tenantId: string): Promise<CopiedLink[]>;
  orgs(tenantId: string): Promise<TeamRecord['orgs'][number][]>;
  /** The identity pool, or undefined when none is registered. */
  pool(provider: string): Promise<{ topology: string; tenantId: string | null } | undefined>;
  createTenant(tenant: { id: string; slug: string; name: string }): Promise<void>;
  setName(tenantId: string, name: string): Promise<void>;
  link(tenantId: string, link: CopiedLink): Promise<void>;
  /** Remove every link the principal holds in the tenant: the only unlink the shared directory has. */
  unlink(tenantId: string, principal: string): Promise<void>;
  /** Name `link.scopeId` on the link, in one write, only if it is held for `link.principal` with no scope. */
  scopeLink(tenantId: string, link: CopiedLink & { scopeId: string }): Promise<void>;
  createOrg(tenantId: string, org: { id: string; slug: string; name: string }): Promise<void>;
}

/** One write the copy makes to the shared directory. */
export type CopyWrite =
  | { kind: 'create-tenant'; tenant: { id: string; slug: string; name: string } }
  | { kind: 'set-name'; name: string }
  | { kind: 'link'; link: CopiedLink }
  /** A shared link of the same person that names no scope, given the dashboard's in one write. */
  | { kind: 'scope-link'; link: CopiedLink & { scopeId: string } }
  | { kind: 'create-org'; org: { id: string; slug: string; name: string } }
  /** A shared link naming the dashboard scope, of a person local holds no link of: taken back. */
  | { kind: 'take-back'; principal: string; provider: string };

/** What the copy found and did not write. Each names the fact, never a login or a principal. */
export type CopyFinding =
  | { kind: 'local-reaped' }
  | { kind: 'local-closed-not-created' }
  /** A team not active on one side or the other: nothing written to it. */
  | { kind: 'team-not-active'; local: TenantStatus; shared: TenantStatus | null }
  | { kind: 'shared-tombstone' }
  | { kind: 'status-differs'; local: TenantStatus; shared: TenantStatus }
  | { kind: 'link-conflicting'; provider: string }
  | { kind: 'link-other-scope'; provider: string }
  | { kind: 'link-extra'; provider: string }
  | { kind: 'link-pool-refused'; provider: string }
  /** A link the copy read and did not write, because the local side no longer holds it. */
  | { kind: 'link-gone-locally'; provider: string }
  /** A person the local side no longer holds after the copy linked them: their shared links taken back. */
  | { kind: 'link-undone'; provider: string }
  /** A shared link planned for taking back whose person local holds again: left alone. */
  | { kind: 'link-held-again'; provider: string }
  /** The take-back above failed; the person may still be linked on the shared side. */
  | { kind: 'link-undo-failed'; provider: string; code: string }
  | { kind: 'org-conflicting'; orgId: string }
  | { kind: 'org-extra'; orgId: string }
  | { kind: 'write-refused'; write: CopyWrite['kind']; code: string };

export interface CopyPlan {
  writes: CopyWrite[];
  findings: CopyFinding[];
}

const linkKey = (l: { provider: string; externalId: string }): string => JSON.stringify([l.provider, l.externalId]);

/** One login, the caller's: a per-request copy writes and reports this link alone. */
export interface OnlyLink {
  provider: string;
  externalId: string;
}

/**
 * Plan one team's copy. `shared` is undefined when the shared directory has no tenant of the team's id;
 * `dashboardScope` is the scope every copied link names. Pools are asked by the executor, not here.
 * With `only`, the links planned and reported are that login's alone, and no shared-only link is reported.
 */
export function planTeamRecordCopy(
  local: TeamRecord,
  shared: TeamRecord | undefined,
  dashboardScope: string,
  options: { only?: OnlyLink } = {},
): CopyPlan {
  const writes: CopyWrite[] = [];
  const findings: CopyFinding[] = [];
  if (local.tenant.status === 'reaped') return { writes, findings: [{ kind: 'local-reaped' }] };
  if (shared?.tenant.status === 'reaped') return { writes, findings: [{ kind: 'shared-tombstone' }] };

  if (shared === undefined) {
    // A tenant is created `active`, so one created for a closed team would be open until a second write
    // landed. A closed team with no shared tenant is reported instead: nobody it holds may enter it.
    if (local.tenant.status !== 'active') return { writes, findings: [{ kind: 'local-closed-not-created' }] };
    writes.push({ kind: 'create-tenant', tenant: { id: local.tenant.id, slug: local.tenant.slug, name: local.tenant.name } });
  } else {
    if (shared.tenant.status !== local.tenant.status) {
      findings.push({ kind: 'status-differs', local: local.tenant.status, shared: shared.tenant.status });
    }
    // A team being deleted (or suspended) on either side gets no new row.
    if (local.tenant.status !== 'active' || shared.tenant.status !== 'active') {
      findings.push({ kind: 'team-not-active', local: local.tenant.status, shared: shared.tenant.status });
      return { writes, findings };
    }
    if (shared.tenant.name !== local.tenant.name) writes.push({ kind: 'set-name', name: local.tenant.name });
  }

  const sharedLinks = new Map((shared?.links ?? []).map((l) => [linkKey(l), l]));
  const localByKey = new Map(local.links.map((l) => [linkKey(l), l]));
  const planned = options.only === undefined ? local.links : local.links.filter((l) => linkKey(l) === linkKey(options.only!));
  for (const link of planned) {
    const held = sharedLinks.get(linkKey(link));
    if (held === undefined) writes.push({ kind: 'link', link: { ...link, scopeId: dashboardScope } });
    else if (held.principal !== link.principal) findings.push({ kind: 'link-conflicting', provider: link.provider });
    else if (held.scopeId === null) writes.push({ kind: 'scope-link', link: { ...link, scopeId: dashboardScope } });
    else if (held.scopeId !== dashboardScope) findings.push({ kind: 'link-other-scope', provider: link.provider });
  }
  if (options.only === undefined) {
    const localPeople = new Set(local.links.map((l) => l.principal));
    const takenBack = new Set<string>();
    for (const held of shared?.links ?? []) {
      if (localByKey.has(linkKey(held))) continue;
      // The dashboard's own link of a person it no longer holds: a removal whose shared half did not land.
      if (held.scopeId === dashboardScope && !localPeople.has(held.principal)) {
        if (!takenBack.has(held.principal)) writes.push({ kind: 'take-back', principal: held.principal, provider: held.provider });
        takenBack.add(held.principal);
      } else findings.push({ kind: 'link-extra', provider: held.provider });
    }
  }

  const sharedOrgs = new Map((shared?.orgs ?? []).map((o) => [o.id, o]));
  const localOrgs = new Set(local.orgs.map((o) => o.id));
  for (const org of local.orgs) {
    const held = sharedOrgs.get(org.id);
    if (held === undefined) writes.push({ kind: 'create-org', org: { id: org.id, slug: org.slug, name: org.name } });
    else if (held.slug !== org.slug || held.name !== org.name) findings.push({ kind: 'org-conflicting', orgId: org.id });
  }
  for (const held of shared?.orgs ?? []) if (!localOrgs.has(held.id)) findings.push({ kind: 'org-extra', orgId: held.id });

  return { writes, findings };
}

/** Read one team's record from a directory, or undefined when it holds no tenant of that id. */
export async function readTeamRecord(directory: Pick<TeamRecordDirectory, 'tenant' | 'links' | 'orgs'>, tenantId: string): Promise<TeamRecord | undefined> {
  const tenant = await directory.tenant(tenantId);
  if (tenant === undefined) return undefined;
  const [links, orgs] = await Promise.all([directory.links(tenantId), directory.orgs(tenantId)]);
  return { tenant, links, orgs };
}

export interface CopyOutcome extends CopyPlan {
  /** The writes made, or, on a dry run, the writes a copy would make. */
  written: CopyWrite['kind'][];
  dryRun: boolean;
}

/** The code a refused write carried, for the report: a `SubstratError`'s, or `error`. */
function codeOf(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'error';
}

/**
 * Copy one team's record into `shared`. Writes in order, tenant first: when the tenant cannot be
 * created, nothing after it is written, since a link or an org must not land beside a tenant the shared
 * side did not take. A refused link or org is reported and the rest go
 * on. Throws only when a read before the writes fails, so a caller counts that team unreachable rather
 * than agreeing. `options.local` is the local directory, read again around every link write.
 */
export async function copyTeamRecord(
  local: TeamRecord,
  shared: TeamRecordDirectory,
  dashboardScope: string,
  options: { local: Pick<TeamRecordDirectory, 'tenant' | 'links'>; dryRun?: boolean; only?: OnlyLink },
): Promise<CopyOutcome> {
  const held = await readTeamRecord(shared, local.tenant.id);
  const plan = planTeamRecordCopy(local, held, dashboardScope, options.only === undefined ? {} : { only: options.only });
  const findings = [...plan.findings];
  const writes: CopyWrite[] = [];
  // A link into a pool the shared host would refuse is not planned as a write.
  const pools = new Map<string, Awaited<ReturnType<TeamRecordDirectory['pool']>>>();
  for (const w of plan.writes) {
    if (w.kind !== 'link') {
      // A scope-link write names a scope on a link the shared side already holds, so its pool admitted it.
      writes.push(w);
      continue;
    }
    if (!pools.has(w.link.provider)) pools.set(w.link.provider, await shared.pool(w.link.provider));
    const pool = pools.get(w.link.provider);
    if (pool === undefined || (pool.topology === 'tenant-bound' && pool.tenantId !== local.tenant.id)) {
      findings.push({ kind: 'link-pool-refused', provider: w.link.provider });
    } else writes.push(w);
  }
  if (options.dryRun) return { writes, findings, written: writes.map((w) => w.kind), dryRun: true };

  const written: CopyWrite['kind'][] = [];
  const tenantId = local.tenant.id;
  // The local side's links now, read again for every link write.
  const stillHeld = async (links: readonly CopiedLink[], principal: string): Promise<boolean> => {
    const now = new Map((await options.local.links(tenantId)).map((l) => [linkKey(l), l.principal]));
    return links.every((l) => now.get(linkKey(l)) === principal);
  };
  // After a link write: a person local no longer holds (or cannot be read to hold) is unlinked again.
  const settle = async (principal: string, provider: string): Promise<void> => {
    let gone: boolean;
    try {
      gone = !(await options.local.links(tenantId)).some((l) => l.principal === principal);
    } catch {
      gone = true;
    }
    if (!gone) return;
    try {
      await shared.unlink(tenantId, principal);
      findings.push({ kind: 'link-undone', provider });
    } catch (e) {
      findings.push({ kind: 'link-undo-failed', provider, code: codeOf(e) });
    }
  };
  // The team's local status, read again before each write: a team that starts closing gets nothing more.
  const stillActive = async (): Promise<boolean> => {
    const now = await options.local.tenant(tenantId);
    if (now?.status === 'active') return true;
    findings.push({ kind: 'team-not-active', local: now?.status ?? 'reaped', shared: held?.tenant.status ?? null });
    return false;
  };
  for (const w of writes) {
    if (!(await stillActive())) break;
    if (w.kind === 'take-back') {
      // Local is read again: a person it holds again (re-linked meanwhile) keeps their shared link.
      if ((await options.local.links(tenantId)).some((l) => l.principal === w.principal)) {
        findings.push({ kind: 'link-held-again', provider: w.provider });
        continue;
      }
      try {
        await shared.unlink(tenantId, w.principal);
        written.push(w.kind);
      } catch (e) {
        findings.push({ kind: 'write-refused', write: w.kind, code: codeOf(e) });
      }
      continue;
    }
    if (w.kind === 'link' || w.kind === 'scope-link') {
      const { principal, provider } = w.link;
      if (!(await stillHeld([w.link], principal))) {
        findings.push({ kind: 'link-gone-locally', provider });
        continue;
      }
      try {
        if (w.kind === 'scope-link') await shared.scopeLink(tenantId, w.link);
        else await shared.link(tenantId, w.link);
        written.push(w.kind);
      } catch (e) {
        findings.push({ kind: 'write-refused', write: w.kind, code: codeOf(e) });
      }
      await settle(principal, provider);
      continue;
    }
    try {
      if (w.kind === 'create-tenant') await shared.createTenant(w.tenant);
      else if (w.kind === 'set-name') await shared.setName(tenantId, w.name);
      else await shared.createOrg(tenantId, w.org);
      written.push(w.kind);
    } catch (e) {
      findings.push({ kind: 'write-refused', write: w.kind, code: codeOf(e) });
      if (w.kind === 'create-tenant') break;
    }
  }
  return { writes, findings, written, dryRun: false };
}

/**
 * A directory reached through a host's `HostAdmin`: how the dashboard reads its own team records, and
 * how a test stands a second, real directory up as the shared side. Never the dashboard's binding to the
 * shared directory, whose host would fan a write out into the team's app scopes from this script.
 */
export function adminTeamRecordDirectory(admin: HostAdmin, actor: PlatformActorId): TeamRecordDirectory {
  const tid = (id: string) => tenantId.parse(id);
  return {
    tenant: async (id) => {
      const t = await admin.getTenant(actor, tid(id));
      return t && { id: t.id, slug: t.slug, name: t.name, status: t.status };
    },
    links: async (id) =>
      (await admin.listIdentityLinks(actor, tid(id))).map((l) => ({
        provider: l.provider,
        externalId: l.externalId,
        principal: l.principal,
        scopeId: l.scopeId ?? null,
      })),
    orgs: async (id) => (await admin.listOrgs(actor, tid(id))).map((o) => ({ id: o.id, slug: o.slug, name: o.name })),
    pool: async (provider) => {
      const p = await admin.getIdentityPool(actor, provider);
      return p && { topology: p.topology, tenantId: p.tenantId ?? null };
    },
    createTenant: (t) => admin.createTenant(actor, { id: tid(t.id), slug: t.slug, name: t.name }),
    setName: (id, name) => admin.setTenantName(actor, tid(id), name),
    link: (id, l) =>
      admin.linkIdentity(actor, {
        provider: l.provider,
        externalId: l.externalId,
        principal: principalId.parse(l.principal),
        tenantId: tid(id),
        ...(l.scopeId === null ? {} : { scopeId: scopeId.parse(l.scopeId) }),
      }),
    unlink: (id, principal) => admin.unlinkIdentity(actor, tid(id), principalId.parse(principal)),
    // `HostAdmin` has no door that names a link's scope in place, and the dashboard's own directory is
    // never the copy's target: refused, never emulated by an unlink and a link.
    scopeLink: async () => {
      throw substratError('unavailable', 'a directory reached through HostAdmin cannot name a link\'s scope in place');
    },
    createOrg: (id, o) => admin.createOrg(actor, { id: orgId.parse(o.id), tenantId: tid(id), slug: o.slug, name: o.name }),
  };
}

/** The shared directory object's own methods the copy calls, as the `SHARED_CONTROL_PLANE` binding answers them. */
export interface SharedDirectoryObject {
  getTenant(tenantId: string): Promise<{ id: string; slug: string; name: string; status: TenantStatus } | undefined>;
  dumpTenantIdentities(tenantId: string): Promise<{ provider: string; external_id: string; principal_id: string; scope_id: string | null }[]>;
  listOrgs(tenantId: string): Promise<{ org_id: string; slug: string; name: string }[]>;
  readPool(provider: string): Promise<{ topology: string; tenant_id: string | null } | undefined>;
  createTenant(id: string, slug: string, name: string, createdAt: string, provisionedByTenant: null, audit: SharedAuditEntry): Promise<unknown>;
  setTenantName(tenantId: string, name: string, audit: SharedAuditEntry): Promise<unknown>;
  linkIdentity(
    provider: string,
    externalId: string,
    principal: string,
    tenantId: string,
    scopeId: string | null,
    createdAt: string,
    audit: SharedAuditEntry,
  ): Promise<unknown>;
  unlinkIdentity(tenantId: string, principal: string, audit: SharedAuditEntry): Promise<unknown>;
  scopeIdentityLink(tenantId: string, provider: string, externalId: string, principal: string, scopeId: string, audit: SharedAuditEntry): Promise<unknown>;
  insertOrg(orgId: string, tenantId: string, slug: string, name: string, createdAt: string, audit: SharedAuditEntry): Promise<unknown>;
}

/** The admin row the shared directory writes in the unit of each copied write. */
export interface SharedAuditEntry {
  id: string;
  actor: string;
  action: string;
  tenantId: string;
  scopeId: null;
  vertical: null;
  causedBy: null;
  onBehalfOf: null;
  before: null;
  after: unknown;
  at: string;
}

/**
 * The shared directory, reached through its own object (`SHARED_CONTROL_PLANE`), the brief's privileged
 * path: no HTTP route and no host, so no write fans out into the team's app scopes from the dashboard's
 * script. Every write carries its admin row, written by the object in the same unit, as the dashboard's
 * staff actor. `newId` and `now` are injected for tests.
 */
export function sharedTeamRecordDirectory(
  object: SharedDirectoryObject,
  actor: PlatformActorId,
  clock: { newId(): string; now(): string },
): TeamRecordDirectory {
  const audit = (action: string, tenant: string, after: unknown): SharedAuditEntry => ({
    id: clock.newId(),
    actor,
    action,
    tenantId: tenant,
    scopeId: null,
    vertical: null,
    causedBy: null,
    onBehalfOf: null,
    before: null,
    after,
    at: clock.now(),
  });
  return {
    tenant: async (id) => {
      const t = await object.getTenant(id);
      return t && { id: t.id, slug: t.slug, name: t.name, status: t.status };
    },
    links: async (id) =>
      (await object.dumpTenantIdentities(id)).map((r) => ({ provider: r.provider, externalId: r.external_id, principal: r.principal_id, scopeId: r.scope_id })),
    orgs: async (id) => (await object.listOrgs(id)).map((o) => ({ id: o.org_id, slug: o.slug, name: o.name })),
    pool: async (provider) => {
      const p = await object.readPool(provider);
      return p && { topology: p.topology, tenantId: p.tenant_id };
    },
    createTenant: async (t) => {
      await object.createTenant(t.id, t.slug, t.name, clock.now(), null, audit('createTenant', t.id, { slug: t.slug, name: t.name }));
    },
    setName: async (id, name) => {
      await object.setTenantName(id, name, audit('setTenantName', id, { name }));
    },
    link: async (id, l) => {
      await object.linkIdentity(l.provider, l.externalId, l.principal, id, l.scopeId, clock.now(), audit('linkIdentity', id, { provider: l.provider, scopeId: l.scopeId }));
    },
    unlink: async (id, principal) => {
      await object.unlinkIdentity(id, principal, audit('unlinkIdentity', id, { unlinked: true }));
    },
    scopeLink: async (id, l) => {
      await object.scopeIdentityLink(id, l.provider, l.externalId, l.principal, l.scopeId, audit('scopeIdentityLink', id, { provider: l.provider, scopeId: l.scopeId }));
    },
    createOrg: async (id, o) => {
      await object.insertOrg(o.id, id, o.slug, o.name, clock.now(), audit('createOrg', id, { orgId: o.id, slug: o.slug }));
    },
  };
}

/** One team's line in a sweep. Names the team and the facts, never a login or a principal. */
export type SweptTeam =
  | { teamId: string; outcome: 'copied'; written: CopyWrite['kind'][]; findings: CopyFinding[] }
  | { teamId: string; outcome: 'no-dashboard-scope' | 'unreachable' };

export interface TeamRecordSweepDeps {
  /** A page of the dashboard's teams, by id, after `cursor`. */
  teams(page: { limit: number; cursor?: string | undefined }): Promise<{ id: string }[]>;
  local: Pick<TeamRecordDirectory, 'tenant' | 'links' | 'orgs'>;
  dashboardScope(teamId: string): Promise<string | null>;
  shared: TeamRecordDirectory;
  log?: (line: Record<string, unknown>) => void;
}

/**
 * The paged staff sweep: copy (or, with `dryRun`, plan) each team of one page. A team whose shared side
 * cannot be read is `unreachable`, never agreement; a team with no dashboard scope has no scope to name
 * its links for, and is reported rather than copied.
 */
export async function sweepTeamRecords(
  deps: TeamRecordSweepDeps,
  page: { limit: number; cursor?: string | undefined },
  options: { dryRun: boolean },
): Promise<{ dryRun: boolean; teams: SweptTeam[]; nextCursor: string | null }> {
  const teams = await deps.teams(page);
  const out: SweptTeam[] = [];
  for (const { id } of teams) {
    const local = await readTeamRecord(deps.local, id);
    const scope = local === undefined ? null : await deps.dashboardScope(id);
    if (local === undefined || scope === null) {
      out.push({ teamId: id, outcome: 'no-dashboard-scope' });
      continue;
    }
    try {
      const done = await copyTeamRecord(local, deps.shared, scope, { local: deps.local, dryRun: options.dryRun });
      out.push({ teamId: id, outcome: 'copied', written: done.written, findings: done.findings });
    } catch (e) {
      deps.log?.({ event: 'dashboard.team-record-copy.unreachable', tenantId: id, code: codeOf(e) });
      out.push({ teamId: id, outcome: 'unreachable' });
    }
  }
  return { dryRun: options.dryRun, teams: out, nextCursor: teams.length === page.limit ? teams[teams.length - 1]!.id : null };
}
