import { z, type PlatformActorId, type TenantId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { HostAdmin } from '@substrat-run/kernel';

/**
 * #4379: the one-off backfill of builder-studio projects removed before a removal marked the project
 * for the 30-day purge, approved by the owner on 2026-12-24. Those projects left their conversation
 * record and turn rows behind with no mark, so nothing would ever delete them.
 *
 * One call is one page. The studio names the projects that ran a turn and carry no mark
 * (`GET /internal/record-backfill`). The studio does not know every agent a team has: besides the
 * team's own, one per scope an app let people build for (D-94). The directory does
 * (`studioAdmittedScopes`), so this reads them per team and hands them on. The studio then asks every
 * one of those agents, and only a project that none lists, every one answering, is listed as removed
 * (`POST /internal/record-backfill`). A project whose state cannot be read is listed as unreadable,
 * never as removed.
 *
 * A dry run unless the body says `"dryRun": false`. A run marks each removed project as removed now,
 * so its 30 days count from the run. A second run adds nothing: a marked project is no longer a
 * candidate. Each page writes an admin-log row (`backfillStudioRemovedProjects`) from the studio's
 * answer; a run writes one before it too, naming every project it sends to be judged. The answer and
 * the rows name projects and teams by id, and counts; nothing of a record.
 */

/** Projects per page, and admitted scopes per team: more than that and the team's projects are not judged. */
export const STUDIO_RECORD_BACKFILL_PAGE_MAX = 20;
export const STUDIO_RECORD_BACKFILL_SCOPES_MAX = 20;

const id = z.string().min(1).max(64);

const candidatesPage = z.object({
  projects: z.array(z.object({ projectId: id, tenantId: id.nullable() })),
  nextCursor: id.nullable(),
});

const unreadableProject = z.object({ projectId: id, tenantId: id, reason: z.string().max(500) });

const judgedPage = z.object({
  dryRun: z.boolean(),
  removed: z.array(z.object({ projectId: id, tenantId: id, purgeAfter: z.string().optional() })),
  unreadable: z.array(unreadableProject),
  already: z.array(z.object({ projectId: id, tenantId: id })),
  counts: z.object({
    judged: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
    listed: z.number().int().nonnegative(),
    unreadable: z.number().int().nonnegative(),
    already: z.number().int().nonnegative(),
  }),
});

export interface StudioRecordBackfillPage {
  dryRun: boolean;
  /** Where this page started, and where the next one starts; null at the end. */
  cursor: string | null;
  nextCursor: string | null;
  /** Marked now, or in a dry run what a run would mark, with the date a run sets for the purge. */
  removed: { projectId: string; tenantId: string; purgeAfter?: string }[];
  /** Never listed as removed: what could not be read. */
  unreadable: { projectId: string; tenantId: string | null; reason: string }[];
  /** Marked already, by an earlier run or a removal, between the page read and the run. */
  already: { projectId: string; tenantId: string }[];
  counts: { judged: number; removed: number; listed: number; unreadable: number; already: number };
}

/** The builder studio's two backfill routes, behind the platform service token. */
export interface StudioRecordBackfillService {
  candidates(page: { after?: string; limit: number }): Promise<z.infer<typeof candidatesPage>>;
  judge(body: { dryRun: boolean; projects: { projectId: string; tenantId: string; scopeIds: string[] | null }[] }): Promise<z.infer<typeof judgedPage>>;
  /** Drop a project's removal mark, deleting nothing. `tenantId` is the mark's team, null when none was dropped. */
  keep(projectId: string): Promise<z.infer<typeof keptMark>>;
}

const keptMark = z.object({ dropped: z.boolean(), tenantId: id.nullable() });

export function studioRecordBackfillService(
  service: { fetch(request: Request): Promise<Response> } | undefined,
  token: string | undefined,
): StudioRecordBackfillService {
  const call = async <T>(request: () => Request, schema: { parse(value: unknown): T }): Promise<T> => {
    if (!service || !token) throw new ControlPlaneError(503, 'the builder studio is not configured');
    let response: Response;
    try {
      response = await service.fetch(request());
    } catch (e) {
      console.error('studio-record-backfill.connection-failed', { detail: e instanceof Error ? e.message : String(e) });
      throw new ControlPlaneError(502, 'the builder studio connection failed before it answered');
    }
    if (!response.ok) {
      const problem = (await response.json().catch(() => null)) as { detail?: string } | null;
      throw new ControlPlaneError(response.status >= 500 ? 502 : response.status, problem?.detail ?? 'the builder studio refused the backfill');
    }
    try {
      return schema.parse(await response.json());
    } catch {
      throw new ControlPlaneError(502, 'the builder studio answered the backfill in a shape this control plane does not know');
    }
  };
  const url = 'https://builder/internal/record-backfill';
  return {
    candidates: ({ after, limit }) => {
      const query = new URLSearchParams({ limit: String(limit), ...(after ? { after } : {}) });
      return call(() => new Request(`${url}?${query}`, { headers: { 'x-service-token': token! } }), candidatesPage);
    },
    keep: (projectId) =>
      call(
        () => new Request(`${url}/keep`, { method: 'POST', headers: { 'x-service-token': token!, 'content-type': 'application/json' }, body: JSON.stringify({ projectId }) }),
        keptMark,
      ),
    judge: (body) =>
      call(
        () => new Request(url, { method: 'POST', headers: { 'x-service-token': token!, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        judgedPage,
      ),
  };
}

export interface StudioRecordBackfillDeps {
  admin: Pick<HostAdmin, 'studioAdmittedScopes' | 'recordStudioRecordBackfill' | 'recordStudioRemovalKept'>;
  actor: PlatformActorId;
  studio: StudioRecordBackfillService;
}

/** One page of the backfill: judged, marked unless a dry run, and written to the admin log. */
export async function backfillStudioRecords(
  { admin, actor, studio }: StudioRecordBackfillDeps,
  body: { dryRun: boolean; cursor?: string; limit: number },
): Promise<StudioRecordBackfillPage> {
  // Refused before anything is read: a page nobody could audit is never run.
  if (!admin.recordStudioRecordBackfill) throw new ControlPlaneError(501, 'this host cannot record the studio backfill on its admin log');
  const limit = Math.min(body.limit, STUDIO_RECORD_BACKFILL_PAGE_MAX);
  const page = await studio.candidates({ limit, ...(body.cursor ? { after: body.cursor } : {}) });

  const unreadable: StudioRecordBackfillPage['unreadable'] = [];
  const scopesOf = new Map<string, string[] | null>();
  const projects: { projectId: string; tenantId: string; scopeIds: string[] | null }[] = [];
  for (const p of page.projects) {
    if (p.tenantId === null) {
      unreadable.push({ projectId: p.projectId, tenantId: null, reason: 'the turn rows do not name one team' });
      continue;
    }
    if (!scopesOf.has(p.tenantId)) {
      let scopes: string[] | null = null;
      try {
        // One more than the bound, so a team over it is told apart from one exactly at it.
        if (admin.studioAdmittedScopes) scopes = await admin.studioAdmittedScopes(actor, p.tenantId as TenantId, STUDIO_RECORD_BACKFILL_SCOPES_MAX + 1);
      } catch (e) {
        console.error('studio-record-backfill.scopes-unread', { tenantId: p.tenantId, detail: e instanceof Error ? e.message : String(e) });
      }
      scopesOf.set(p.tenantId, scopes);
    }
    projects.push({ projectId: p.projectId, tenantId: p.tenantId, scopeIds: scopesOf.get(p.tenantId)! });
  }

  // Before a run asks the studio, the log names every project it may mark: a call whose answer is
  // lost, or whose last row fails, leaves no mark unnamed. A retry would not find them again, since
  // the candidates leave a marked project out. A dry run marks nothing, so it writes its answer alone.
  const askedIds = projects.map((p) => p.projectId);
  if (!body.dryRun && projects.length) {
    await admin.recordStudioRecordBackfill(actor, {
      dryRun: false,
      cursor: body.cursor ?? null,
      nextCursor: page.nextCursor,
      judged: 0, removed: 0, listed: 0, unreadable: 0, already: 0,
      projectIds: [],
      alreadyIds: [],
      answered: false,
      askedIds,
    });
  }
  const judged = projects.length
    ? await studio.judge({ dryRun: body.dryRun, projects })
    : { dryRun: body.dryRun, removed: [], unreadable: [], already: [], counts: { judged: 0, removed: 0, listed: 0, unreadable: 0, already: 0 } };
  const answer: StudioRecordBackfillPage = {
    dryRun: body.dryRun,
    cursor: body.cursor ?? null,
    nextCursor: page.nextCursor,
    removed: judged.removed,
    unreadable: [...unreadable, ...judged.unreadable],
    already: judged.already,
    counts: {
      ...judged.counts,
      judged: judged.counts.judged + unreadable.length,
      unreadable: judged.counts.unreadable + unreadable.length,
    },
  };
  await admin.recordStudioRecordBackfill(actor, {
    dryRun: answer.dryRun,
    cursor: answer.cursor,
    nextCursor: answer.nextCursor,
    ...answer.counts,
    projectIds: answer.removed.map((r) => r.projectId),
    alreadyIds: answer.already.map((r) => r.projectId),
    answered: true,
    askedIds,
  });
  return answer;
}

/**
 * The way back for a project marked by mistake (#4379 review): staff drop its removal mark before the
 * purge, deleting nothing. Any mark, the backfill's or a removal's. Written to the admin log after the
 * studio's answer, under the mark's team, whether or not a mark was there to drop.
 */
export async function keepStudioRemovedProject(
  { admin, actor, studio }: StudioRecordBackfillDeps,
  projectId: string,
): Promise<{ projectId: string; dropped: boolean; tenantId: string | null }> {
  if (!admin.recordStudioRemovalKept) throw new ControlPlaneError(501, 'this host cannot record a dropped studio mark on its admin log');
  // The attempt first: a retry after a lost answer finds no mark to drop, so this row is what names the
  // staff action. If it cannot be written, the studio is not asked.
  await admin.recordStudioRemovalKept(actor, { projectId, tenantId: null, dropped: false, answered: false });
  const { dropped, tenantId } = await studio.keep(projectId);
  await admin.recordStudioRemovalKept(actor, { projectId, tenantId: tenantId as TenantId | null, dropped, answered: true });
  return { projectId, dropped, tenantId };
}

/** Scopes per tenant the studio's purge is told at most; a tenant with more is refused, which keeps its projects. */
export const STUDIO_ADMITTED_SCOPES_MAX = 100;

/**
 * A tenant's scopes with a studio admission on record, for the studio's purge (#4379 review), which asks
 * each one's workspace before it deletes. Refused, never cut short: a list missing a scope would let the
 * purge delete a project that scope still holds.
 */
export async function studioAdmittedScopesFor(
  { admin, actor }: Pick<StudioRecordBackfillDeps, 'admin' | 'actor'>,
  tenantId: TenantId,
): Promise<{ scopeIds: string[] }> {
  if (!admin.studioAdmittedScopes) throw new ControlPlaneError(501, 'this host cannot say which scopes have a studio workspace');
  const scopeIds = await admin.studioAdmittedScopes(actor, tenantId, STUDIO_ADMITTED_SCOPES_MAX + 1);
  if (scopeIds.length > STUDIO_ADMITTED_SCOPES_MAX) throw new ControlPlaneError(409, `the tenant has more than ${STUDIO_ADMITTED_SCOPES_MAX} scopes with a studio workspace`);
  return { scopeIds };
}
