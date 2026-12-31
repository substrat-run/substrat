import { LIST_PAGE_MAX, type HostnameBinding, type PlatformActorId, type Scope, type ScopeId, type TenantId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { z } from '@substrat-run/contracts';
import { unreapedChildrenOf } from './child-scopes.js';

/**
 * #4696: what a person confirms before a scope is retired, and what the server compares with it.
 *
 * The plan is the scope's family as the reap sees it (its unreaped children and itself), each
 * member's lifecycle state and revision, and every name bound to any of them. `plan` is a digest of exactly
 * that, so a client sends back the one string it was shown and the server reads the family again.
 * A different digest means something changed after the confirmation: a member came or went, a
 * status or archive moved (also if it moved back), a name was bound or released. The action is then refused before it
 * touches anything, and the person confirms the new plan.
 *
 * The state is what the record carries (status, when it was archived and from what, whether it is a
 * fork) and `revision`, a string the host changes at every status change (#5537): a suspend and an
 * unsuspend leave the record as it was, and change the revision.
 */
export interface RetirePlan {
  plan: string;
  family: RetirePlanMember[];
  hostnames: { scopeId: ScopeId; hostname: string }[];
}

export interface RetirePlanMember {
  scopeId: ScopeId;
  status: Scope['status'];
  archivedAt: string | null;
  archivedFromStatus: Scope['status'] | null;
  forkedFrom: ScopeId | null;
  /** `HostAdmin.scopeLifecycleRevisions`, compared for equality only. */
  revision: string;
}

/** Every binding of one member. An address an archived member keeps is left out unless `held` asks for it. */
async function bindingsOf(
  admin: Pick<HostAdmin, 'listHostnames'>,
  actor: PlatformActorId,
  tenantId: TenantId,
  scopeId: ScopeId,
  held?: 'include',
): Promise<HostnameBinding[]> {
  const out: HostnameBinding[] = [];
  for (let cursor: string | undefined; ; ) {
    const page = await admin.listHostnames(actor, { tenantId, scopeId, limit: LIST_PAGE_MAX, ...(held ? { held } : {}), ...(cursor ? { cursor } : {}) });
    out.push(...page);
    if (page.length < LIST_PAGE_MAX) return out;
    cursor = page[page.length - 1]!.hostname;
  }
}

/** The plan of `scope`'s retirement as the directory holds it now. */
export async function retirePlanOf(
  admin: Pick<HostAdmin, 'listScopes' | 'listHostnames' | 'scopeLifecycleRevisions'>,
  actor: PlatformActorId,
  scope: Scope,
): Promise<RetirePlan> {
  const members = [...(await unreapedChildrenOf(admin, actor, scope.tenantId, scope.id)), scope];
  // Read after the members: a change between the two reads leaves a plan that no later one equals.
  const revisions = await admin.scopeLifecycleRevisions(actor, scope.tenantId, members.map((m) => m.id));
  const family = members
    .map((m) => ({
      scopeId: m.id,
      status: m.status,
      archivedAt: m.archivedAt,
      archivedFromStatus: m.archivedFromStatus ?? null,
      forkedFrom: m.forkedFrom,
      revision: revisions[m.id] ?? '',
    }))
    .sort((a, b) => (a.scopeId < b.scopeId ? -1 : a.scopeId > b.scopeId ? 1 : 0));
  const hostnames: RetirePlan['hostnames'] = [];
  for (const m of family) {
    for (const b of await bindingsOf(admin, actor, scope.tenantId, m.scopeId)) hostnames.push({ scopeId: m.scopeId, hostname: b.hostname.toLowerCase() });
  }
  hostnames.sort((a, b) => (a.scopeId === b.scopeId ? (a.hostname < b.hostname ? -1 : 1) : a.scopeId < b.scopeId ? -1 : 1));
  return { plan: await digestOf(family, hostnames), family, hostnames };
}

/** The digest of a plan's contents, each member's fields in one order so a plan sent back digests as it was answered. */
async function digestOf(family: readonly RetirePlanMember[], hostnames: RetirePlan['hostnames']): Promise<string> {
  const canonical = {
    family: family.map((m) => ({ scopeId: m.scopeId, status: m.status, archivedAt: m.archivedAt, archivedFromStatus: m.archivedFromStatus, forkedFrom: m.forkedFrom, revision: m.revision })),
    hostnames: hostnames.map((h) => ({ scopeId: h.scopeId, hostname: h.hostname })),
  };
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(canonical))));
  return [...digest].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * The plan as a client sends it back: the whole answer of `GET …/retire-plan` (or of the archive), so a
 * refusal can say what moved. Its digest must be its contents' — a plan edited on the way is refused as
 * not one — and that is all it proves: a client that sends the current plan has confirmed the current plan.
 */
export const retirePlanBody = z
  .object({
    plan: z.string().regex(/^[0-9a-f]{64}$/),
    family: z
      .array(
        z.object({
          scopeId: z.string(),
          status: z.string(),
          archivedAt: z.string().nullable(),
          archivedFromStatus: z.string().nullable(),
          forkedFrom: z.string().nullable(),
          revision: z.string(),
        }),
      )
      .min(1),
    hostnames: z.array(z.object({ scopeId: z.string(), hostname: z.string() })),
  })
  .transform((p) => p as unknown as RetirePlan);

/** Whether a plan sent back is the one its digest names. */
export async function planIsWhole(p: RetirePlan): Promise<boolean> {
  return (await digestOf(p.family, p.hostnames)) === p.plan;
}

const nameKey = (h: { scopeId: string; hostname: string }) => `${h.scopeId} ${h.hostname}`;

/**
 * When each binding was made, kept ones included, for the members whose names differ between the two
 * plans. A plan lists no kept address, so an archive takes one off the list and an unarchive puts it
 * back with nobody releasing or binding it: this is what tells those apart.
 */
async function boundSince(
  admin: Pick<HostAdmin, 'listHostnames'>,
  actor: PlatformActorId,
  tenantId: TenantId,
  confirmed: RetirePlan,
  current: RetirePlan,
): Promise<Map<string, string>> {
  const were = new Set(confirmed.hostnames.map(nameKey));
  const are = new Set(current.hostnames.map(nameKey));
  const differ = [...confirmed.hostnames.filter((h) => !are.has(nameKey(h))), ...current.hostnames.filter((h) => !were.has(nameKey(h)))];
  const since = new Map<string, string>();
  for (const scopeId of new Set(differ.map((h) => h.scopeId))) {
    for (const b of await bindingsOf(admin, actor, tenantId, scopeId, 'include')) since.set(nameKey({ scopeId, hostname: b.hostname.toLowerCase() }), b.createdAt);
  }
  return since;
}

/**
 * What moved between the confirmed plan and the current one, in words, and whether the plan only
 * SHRANK: members gone (reaped), names gone, and nothing added or changed in what is left. A reap
 * admits a shrunk plan, because it can only remove less than was confirmed — and that is the state a
 * reap leaves when it released the names and some members' wipes, then failed: run again, it finishes
 * (#4696), instead of being refused for the server's own release. `since` (`boundSince`) words a name
 * that came or went; it decides nothing.
 */
export function planDifferences(confirmed: RetirePlan, current: RetirePlan, since: ReadonlyMap<string, string>): { changes: string[]; onlyShrunk: boolean } {
  const changes: string[] = [];
  let grew = false;
  const was = new Map(confirmed.family.map((m) => [m.scopeId, m]));
  const now = new Map(current.family.map((m) => [m.scopeId, m]));
  for (const m of current.family) {
    const before = was.get(m.scopeId);
    if (!before) {
      grew = true;
      changes.push(`${m.scopeId} joined the app (${m.status}${m.forkedFrom ? `, a fork of ${m.forkedFrom}` : ''})`);
      continue;
    }
    if (before.status !== m.status) {
      grew = true;
      changes.push(`${m.scopeId} is ${m.status}, was ${before.status}`);
    } else if (before.archivedAt !== m.archivedAt || before.archivedFromStatus !== m.archivedFromStatus || before.forkedFrom !== m.forkedFrom) {
      grew = true;
      changes.push(`${m.scopeId} is still ${m.status}, but its record changed (archived at ${m.archivedAt ?? 'never'}, was ${before.archivedAt ?? 'never'})`);
    } else if (before.revision !== m.revision) {
      grew = true;
      changes.push(`${m.scopeId} is ${m.status} again, after its status changed`);
    }
  }
  for (const m of confirmed.family) if (!now.has(m.scopeId)) changes.push(`${m.scopeId} is gone (reaped)`);
  const namesWere = new Set(confirmed.hostnames.map(nameKey));
  const namesNow = new Set(current.hostnames.map(nameKey));
  for (const h of current.hostnames) {
    if (namesWere.has(nameKey(h))) continue;
    grew = true;
    // Bound before the archive the plan was confirmed under: kept then, so not listed.
    const archivedAt = was.get(h.scopeId)?.archivedAt;
    const boundAt = since.get(nameKey(h));
    const wasKept = archivedAt && boundAt && Date.parse(boundAt) < Date.parse(archivedAt);
    changes.push(wasKept ? `${h.hostname} is back on ${h.scopeId}, which kept it while archived` : `${h.hostname} was bound to ${h.scopeId}`);
  }
  for (const h of confirmed.hostnames) {
    if (namesNow.has(nameKey(h))) continue;
    changes.push(since.has(nameKey(h)) ? `${h.hostname} no longer serves ${h.scopeId}, and is kept for its team` : `${h.hostname} was released from ${h.scopeId}`);
  }
  return { changes, onlyShrunk: !grew };
}

/** The sentence a refusal carries when the plan moved, the same for every action it guards. */
export const PLAN_CHANGED =
  'this app changed after the plan was confirmed (a member, its state or its names) — nothing was done; review the current plan and confirm again';

/**
 * The confirmed plan against the directory now: `holds`, `unknown` (no such scope), or `moved` with what
 * moved in words and the current plan. `admitShrunk` (the reap) lets a plan that only shrank hold.
 */
export async function judgePlan(
  admin: Pick<HostAdmin, 'getScopeRecord' | 'listScopes' | 'listHostnames' | 'scopeLifecycleRevisions'>,
  actor: PlatformActorId,
  tenantId: TenantId,
  scopeId: ScopeId,
  confirmed: RetirePlan,
  opts: { admitShrunk?: boolean } = {},
): Promise<{ kind: 'holds' } | { kind: 'unknown' } | { kind: 'moved'; changes: string[]; current: RetirePlan }> {
  const scope = await admin.getScopeRecord(actor, tenantId, scopeId);
  if (!scope) return { kind: 'unknown' };
  const current = await retirePlanOf(admin, actor, scope);
  if (current.plan === confirmed.plan) return { kind: 'holds' };
  const { changes, onlyShrunk } = planDifferences(confirmed, current, await boundSince(admin, actor, tenantId, confirmed, current));
  if (opts.admitShrunk && onlyShrunk) return { kind: 'holds' };
  return { kind: 'moved', changes, current };
}
