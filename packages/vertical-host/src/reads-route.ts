/**
 * `POST <base>/reads` — many declared reads in one request (#4361, RFC live-client §3).
 *
 * It offers nothing the single routes do not: the same operations, as the same person, through the
 * same door of the scope. `@substrat-run/kernel`'s `read-together.ts` says what a batch means; this
 * file decides which operations may be in one, and puts the answers on the wire.
 *
 * **A read the app answers in its own way is not answered here.** The single route is then the only
 * place that says what the app wants said, so the batch answers `alone` and the client calls it:
 *
 *  - the app put a route or a middleware of its own in front of the read's path, and it would not
 *    also run here (`readsLeftOff`);
 *  - the read's answer carries an entity tag, in a header (#129);
 *  - the read failed with an error the platform has no name for, or one the app's `onError` answers.
 */
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { serializeWithoutRowCursors, substratError, z, type Problem } from '@substrat-run/contracts';
import { isAcceptedReadSignals, isUpgradeRequest, READ_TOGETHER_LIMITS, shapeReadInput, type ReadTable, type ReadTogetherLimits, type ScopeStub, type TogetherRead } from '@substrat-run/kernel';
import { classifyError, problemOf, refuse, withRequestIdMember } from './errors.js';
import { INVOCATION_RECORD_KEY, invocationStampOf, requestIdOf, type InvocationRecord } from './invocation-log.js';
import { carriesAct, routeAnsweringAt, servedPathOf, type RegisteredRoute } from './mcp-guard.js';
import { refuseLivePoll, refuseNotAnUpgrade } from './live.js';
import { sameOrigin } from './same-origin.js';
import { readSignalsUpgradeOf } from './read-signals-upgrade.js';

/** The exchange's own version, apart from any package's: the first a page and an app can both speak. */
export const READS_VERSION = 1;

export interface MountReadsOptions {
  /** Tightens what one request may ask for. */
  readonly limits?: Partial<ReadTogetherLimits>;
}

/** One declared `GET`, as the mount hands it over. */
export interface ReadDecl {
  readonly operation: string;
  /** The path it is served at, as Hono registers it. */
  readonly path: string;
  readonly paged: boolean;
  /** Its answer carries the entity tag the next write needs (#129), which a batch has nowhere to put. */
  readonly tagged: boolean;
  /** Fields the model pins to one value, which no caller may set. */
  readonly pinned: Readonly<Record<string, unknown>>;
  /** Whether it declares an input. One that does not is run with none, as its route runs it. */
  readonly takesInput: boolean;
}

/** What the answers look like on the wire. */
export type ReadsAnswer =
  | { readonly id: string; readonly result: unknown; readonly more?: boolean; readonly total?: number; readonly token: string }
  | { readonly id: string; readonly same: true; readonly token: string }
  /** `token` names a refusal (#4361 row 6), so a page that shows one can say so on the signal socket. */
  | { readonly id: string; readonly problem: Problem; readonly token?: string }
  | { readonly id: string; readonly later: true }
  | { readonly id: string; readonly alone: true };

const outcomeOf = (answer: ReadsAnswer): string =>
  'problem' in answer ? answer.problem.code ?? String(answer.problem.status) : 'same' in answer ? 'same' : 'later' in answer ? 'later' : 'alone' in answer ? 'alone' : 'ok';

const requestOf = (limits: ReadTogetherLimits) =>
  z.object({
    v: z.literal(READS_VERSION),
    reads: z
      .array(
        z.object({
          id: z.string().min(1).max(64),
          operation: z.string().min(1).max(200),
          input: z.record(z.string(), z.unknown()).optional(),
          pages: z.number().int().min(1).max(limits.pages).optional(),
          have: z.string().max(128).optional(),
        }),
      )
      .min(1)
      .max(limits.reads),
  });

const segmentsOf = (path: string) => path.split('/').filter((s) => s !== '');
/** A segment Hono may match against no segment or several: a `*`, a parameter's regex, an optional one. */
const stretches = (segment: string | undefined) => segment !== undefined && /[*{?]/.test(segment);

/**
 * Whether some request could reach both patterns. Wide on purpose: a pair it cannot tell apart counts
 * as overlapping, and the read is then called at its own route, which is always right. So nothing is
 * said of what follows a segment that stretches: Hono's routers do not agree on it either.
 */
function overlap(a: string, b: string): boolean {
  const as = segmentsOf(a);
  const bs = segmentsOf(b);
  for (let i = 0; ; i++) {
    const x = as[i];
    const y = bs[i];
    if (stretches(x) || stretches(y)) return true;
    if (x === undefined || y === undefined) return x === y;
    if (!x.startsWith(':') && !y.startsWith(':') && x !== y) return false;
  }
}

/**
 * The reads an app's own code stands in front of. `routes` is what the app had registered before its
 * operations were mounted, so each of them runs before the read's own handler does.
 *
 * A middleware that also covers the batch's path runs there too, so `app.use('*', …)` and
 * `app.use('/api/*', …)` leave nothing off. One that looks at the path and acts on some of them is
 * out of sight: it sees the batch as one request to one path. So is one on a PARENT app this one is
 * later mounted under with `route()`: mount the operations on the app that carries the middleware.
 */
export function readsLeftOff(routes: readonly RegisteredRoute[], reads: readonly Pick<ReadDecl, 'operation' | 'path'>[], at: string): ReadonlySet<string> {
  const standing = routes.filter((route) =>
    route.method === 'GET' || (route.method === 'ALL' && routeAnsweringAt([{ method: 'GET', path: route.path }], at) === undefined));
  return new Set(reads.filter((read) => standing.some((route) => overlap(route.path, read.path))).map((read) => read.operation));
}

export function mountReads(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app: Hono<any, any, any>,
  path: string,
  declared: readonly ReadDecl[],
  resolveStub: (c: Context) => Promise<ScopeStub>,
  options: MountReadsOptions & { onError?: (c: Context, err: unknown, operation: string) => Response | undefined | Promise<Response | undefined> },
): void {
  const at = servedPathOf(app, path);
  const taken = routeAnsweringAt(app.routes, at);
  if (taken) {
    throw new Error(
      `mountOperations: ${taken.method} ${taken.path} is registered before the batched reads and would answer at ${at} ` +
        'in their place — move that route off the path, or mount without `reads`',
    );
  }
  const limits = { ...READ_TOGETHER_LIMITS, ...options.limits };
  const request = requestOf(limits);
  const reads = new Map(declared.map((read) => [read.operation, read]));
  const leftOff = readsLeftOff(app.routes, declared.map((r) => ({ ...r, path: servedPathOf(app, r.path) })), at);
  if (leftOff.size > 0) {
    console.warn(
      `substrat: ${[...leftOff].sort().join(', ')} not answered at ${at}: a route or middleware of the app's own runs in ` +
        'front of it and would not run there. The client calls its own route instead.',
    );
  }

  const inputOf = (read: ReadDecl, sent: Record<string, unknown> | undefined): unknown => shapeReadInput(read, sent);

  const answer = async (c: Context, record: InvocationRecord | undefined): Promise<Response> => {
    // #1824: refused before anything resolves it, as on every operation route.
    if (carriesAct(c.req.header('authorization'))) {
      throw new HTTPException(401, { message: 'a delegated token is accepted only at the MCP endpoint' });
    }
    const stub = await resolveStub(c);
    if (record && stub.subjectKind !== undefined) record.principalKind = stub.subjectKind;
    const asked = request.parse(await c.req.json().catch(() => {
      throw new HTTPException(400, { message: 'request body is not valid JSON' });
    })).reads;
    if (new Set(asked.map((r) => r.id)).size !== asked.length) {
      throw substratError('validation_failed', 'two reads in one request have the same `id`');
    }

    const problem = async (id: string, operation: string, err: unknown, token?: string): Promise<ReadsAnswer> => {
      const seen = classifyError(err);
      if (!seen || (await options.onError?.(c, err, operation))) return { id, alone: true };
      return { id, problem: withRequestIdMember(problemOf(seen, err).body, c), ...(token === undefined ? {} : { token }) };
    };

    const answers = new Map<string, ReadsAnswer>();
    const together: TogetherRead[] = [];
    for (const { id, operation, input, pages, have } of asked) {
      const read = reads.get(operation);
      // One answer for a write, an operation with no route and a name nobody has: not told apart.
      if (!read) answers.set(id, await problem(id, operation, substratError('not_found', `no read named '${operation}' is served here`)));
      else if (leftOff.has(operation) || read.tagged || !stub.readTogether) answers.set(id, { id, alone: true });
      else {
        try {
          together.push({
            id, operation, input: inputOf(read, input),
            ...(read.paged ? { pages: pages ?? 1 } : {}),
            ...(have === undefined ? {} : { have }),
          });
        } catch (err) {
          answers.set(id, await problem(id, operation, err));
        }
      }
    }
    if (together.length > 0) {
      const invocationId = requestIdOf(c);
      const names = new Map(together.map((r) => [r.id, r.operation]));
      for (const found of await stub.readTogether!(together, { limits, ...(invocationId === undefined ? {} : { invocationId }) })) {
        answers.set(found.id, 'error' in found ? await problem(found.id, names.get(found.id)!, found.error, found.token) : found);
      }
    }
    if (record) {
      record.reads = asked.map(({ id, operation }) => ({
        operation: reads.has(operation) ? operation : null,
        outcome: outcomeOf(answers.get(id)!),
      }));
    }
    const body = serializeWithoutRowCursors({ v: READS_VERSION, answers: asked.map((r) => answers.get(r.id)) });
    return c.body(body as string, 200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  };

  /**
   * The signal socket on the same path (#4361 row 6, RFC live-client §4): the upgrade, this app's own
   * pages only, then the host's socket as the person the stub is for. The page may watch the reads a
   * batch would run; one the app answers in its own way is left out, and a watch on it is told `poll`.
   */
  const table: ReadTable = Object.fromEntries(
    declared
      .filter((read) => !leftOff.has(read.operation) && !read.tagged)
      .map((read) => [read.operation, {
        paged: read.paged, takesInput: read.takesInput,
        ...(Object.keys(read.pinned).length === 0 ? {} : { pinned: read.pinned }),
      }]),
  );
  app.get(path, async (c) => {
    if (!isUpgradeRequest(c.req.raw)) return refuseNotAnUpgrade(c, 'signals for reads are a WebSocket surface; the reads themselves are a POST');
    if (!sameOrigin(c.req.raw)) return refuse(c, 'forbidden', 'signals for reads are only offered to this app’s own pages');
    if (carriesAct(c.req.header('authorization'))) {
      throw new HTTPException(401, { message: 'a delegated token is accepted only at the MCP endpoint' });
    }
    const stub = await resolveStub(c);
    if (!stub.watchReads) return refuseLivePoll(c, 'signals for reads are not offered here; poll instead');
    const watched = await stub.watchReads(c.req.raw, table);
    // #4591: a host that hands the socket to the runtime (the node host): the server completes the upgrade.
    if (isAcceptedReadSignals(watched)) {
      const upgrade = readSignalsUpgradeOf(c.env);
      if (!upgrade) return refuseLivePoll(c, 'signals for reads need a server that completes the upgrade (serveNode); poll instead');
      return upgrade(watched);
    }
    return watched as Response;
  });

  app.post(path, async (c) => {
    const record =
      ((c as { get?: (k: string) => unknown }).get?.(INVOCATION_RECORD_KEY) as InvocationRecord | undefined) ??
      invocationStampOf(c.req.raw)?.record;
    try {
      return await answer(c, record);
    } catch (err) {
      const seen = classifyError(err);
      if (!seen || err instanceof HTTPException) throw err;
      throw new HTTPException(seen.status, { message: seen.message, cause: err });
    }
  });
}
