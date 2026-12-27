import { Hono } from 'hono';
import { z, type PlatformActorId } from '@substrat-run/contracts';
import { refuse, refuseStatus } from '../problem.js';
import { provisionForm } from './plan.js';
import type { Answer, KeptPassInput, KeptPassSummary, ListedRun, RemoveInput, RunView, SubmitInput, UndoInput, UndoSummary } from './runs.js';

/** What the routes ask of a region's runs object; `RegionRunsDO` answers it. */
export interface RegionRunsApi {
  submit(input: SubmitInput): Promise<Answer<{ run: RunView }>>;
  confirm(runId: string, actor: PlatformActorId): Promise<Answer<{ run: RunView }>>;
  cancel(runId: string, actor: PlatformActorId): Promise<Answer<{ run: RunView }>>;
  undo(runId: string, input: UndoInput): Promise<Answer<{ run: RunView; outcome: UndoSummary }>>;
  removeRegion(runId: string, input: RemoveInput): Promise<Answer<{ run: RunView; outcome: UndoSummary }>>;
  removeKept(runId: string, input: KeptPassInput): Promise<Answer<{ run: RunView; outcome: KeptPassSummary }>>;
  runs(): Promise<ListedRun[]>;
}

export interface RegionRunRoutes {
  /** `REGION_PROVISIONING` is `on`: off, every route answers 404, as if absent. */
  readonly enabled: boolean;
  readonly staff: ((request: Request) => Promise<PlatformActorId | null>) | undefined;
  /** A region's runs object, and the index of regions that have any. Absent: 501. */
  readonly runs: ((regionId: string) => RegionRunsApi) | undefined;
  readonly regions: (() => Promise<string[]>) | undefined;
}

/** A cloud token as typed: one line, no spaces. It goes to the object and comes back in no answer. */
const token = z.string().min(8).max(4096).regex(/^\S+$/);
const submitBody = z.object({ form: provisionForm, token, tokenExpiresAt: z.string().datetime() }).strict();
const undoBody = z.object({
  token, tokenExpiresAt: z.string().datetime(), deleteBucket: z.boolean().optional(), acceptUnaccounted: z.boolean().optional(), revokeAnyway: z.boolean().optional(),
}).strict();
const keptBody = z.object({ token, tokenExpiresAt: z.string().datetime() }).strict();
const regionId = provisionForm.shape.regionId;
/** A removal: the undo's fields, and the region's id typed again by the person. */
const removeBody = undoBody.extend({ confirmRegion: z.string().min(1).max(64) }).strict();
const runId = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);

const answer = <T extends object>(a: Answer<T>, status = 200): Response =>
  a.ok ? Response.json(a, { status, headers: { 'cache-control': 'no-store' } }) : refuseStatus(a.status, a.detail);

/**
 * #4646: staff provision a region from the console. Submit prices the form and keeps a plan; Confirm
 * starts it; Cancel stops it; Undo stops a running run, then removes what it made; Remove region takes a
 * registered region out of the registry, then removes what its run made. Rostered staff only, as the fleet
 * registry is.
 */
export function regionRunRoutes({ enabled, staff, runs, regions }: RegionRunRoutes) {
  const routes = new Hono<{ Variables: { actor: PlatformActorId; runs: (regionId: string) => RegionRunsApi } }>();
  routes.use('*', async (c, next) => {
    if (!enabled) return refuse('not_found', 'No such route.');
    if (!runs || !regions) return refuseStatus(501, 'No region runs bound.');
    const actor = await staff?.(c.req.raw);
    if (!actor) return refuse('unauthenticated', 'Staff sign-in required.');
    if (c.req.method === 'POST' && c.req.header('content-type')?.split(';')[0]?.trim() !== 'application/json') {
      return refuse('validation_failed', 'Expected a JSON request.');
    }
    c.set('actor', actor);
    c.set('runs', runs);
    return next();
  });

  routes.get('/', async (c) => Response.json({ regions: await regions!() }, { headers: { 'cache-control': 'no-store' } }));

  routes.post('/', async (c) => {
    const body = submitBody.safeParse(await c.req.json().catch(() => null));
    // The paths only: an issue's message must never repeat what was typed into the token field.
    if (!body.success) return refuse('validation_failed', `Check ${body.error.issues.map((i) => i.path.join('.') || 'request').join(', ')}.`);
    return answer(await c.var.runs(body.data.form.regionId).submit({ ...body.data, actor: c.var.actor }), 201);
  });

  const target = (params: { region: string; run: string }) => {
    const r = regionId.safeParse(params.region);
    const id = runId.safeParse(params.run);
    return r.success && id.success ? { region: r.data, run: id.data } : undefined;
  };

  routes.get('/:region', async (c) => {
    const r = regionId.safeParse(c.req.param('region'));
    if (!r.success) return refuse('validation_failed', 'Expected a region id.');
    return Response.json({ runs: await c.var.runs(r.data).runs() }, { headers: { 'cache-control': 'no-store' } });
  });

  routes.post('/:region/:run/confirm', async (c) => {
    const t = target({ region: c.req.param('region'), run: c.req.param('run') });
    if (!t) return refuse('validation_failed', 'Expected a region id and a run id.');
    return answer(await c.var.runs(t.region).confirm(t.run, c.var.actor));
  });

  routes.post('/:region/:run/cancel', async (c) => {
    const t = target({ region: c.req.param('region'), run: c.req.param('run') });
    if (!t) return refuse('validation_failed', 'Expected a region id and a run id.');
    return answer(await c.var.runs(t.region).cancel(t.run, c.var.actor));
  });

  routes.post('/:region/:run/undo', async (c) => {
    const t = target({ region: c.req.param('region'), run: c.req.param('run') });
    if (!t) return refuse('validation_failed', 'Expected a region id and a run id.');
    const body = undoBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse('validation_failed', `Check ${body.error.issues.map((i) => i.path.join('.') || 'request').join(', ')}.`);
    return answer(await c.var.runs(t.region).undo(t.run, { ...body.data, actor: c.var.actor }));
  });

  // A registered region out of the registry, then what its run made. A person's call, each time.
  routes.post('/:region/:run/remove-region', async (c) => {
    const t = target({ region: c.req.param('region'), run: c.req.param('run') });
    if (!t) return refuse('validation_failed', 'Expected a region id and a run id.');
    const body = removeBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse('validation_failed', `Check ${body.error.issues.map((i) => i.path.join('.') || 'request').join(', ')}.`);
    return answer(await c.var.runs(t.region).removeRegion(t.run, { ...body.data, actor: c.var.actor }));
  });

  // A later pass over what an undone run's undo kept: its bucket and storage, removed only once they hold nothing.
  routes.post('/:region/:run/remove-kept', async (c) => {
    const t = target({ region: c.req.param('region'), run: c.req.param('run') });
    if (!t) return refuse('validation_failed', 'Expected a region id and a run id.');
    const body = keptBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse('validation_failed', `Check ${body.error.issues.map((i) => i.path.join('.') || 'request').join(', ')}.`);
    return answer(await c.var.runs(t.region).removeKept(t.run, { ...body.data, actor: c.var.actor }));
  });

  return routes;
}
