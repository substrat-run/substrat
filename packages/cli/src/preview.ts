/**
 * `substrat preview` — per-PR preview instances of a PRIVATE vertical
 * (preview-and-snapshots.md §2/§9). A preview forks the tenant's prod scope, binds the
 * PR's just-pushed version to the fork, and serves it on its own `--<tag>` URL; closing
 * the PR reaps it (and a TTL is the GC backstop for an abandoned one).
 *
 * `create` pushes the working tree first (reusing `push()`), so the version it binds is
 * exactly the PR's code — a private vertical's push self-admits, so the bind is a pure
 * self-serve act. The slug is BARE; the control plane forms `<tenantSlug>/<slug>` from
 * the caller's tenant (§5), so a builder never types their own prefix. Auth is the same
 * tenant-scoped push token CI already carries.
 */
import { oidcCallbackUrl, type AppEnvironmentView, type ConnectorRecording, type EnvironmentEffects, type PeerRecording, type PreviewAuth } from '@substrat-run/contracts';
import { ControlPlaneUsageError, type ControlPlaneBuilderClient } from '@substrat-run/control-plane-client';
import { parseJsonBody } from './http.js';
import { planeFor } from './plane.js';
import { failureMessage } from './problem.js';
import { explainAgainst, idOf } from './promote.js';

export interface PreviewCreated {
  scopeId: string;
  hostname: string;
  url: string;
  versionId: string;
  reused: boolean;
  /**
   * What happened to the preview's login (#1704). Absent from a control plane that predates
   * it — which also means nothing was done about the login at all.
   */
  auth?: PreviewAuth;
  /** What settings the preview receives from the app it forks. */
  notes?: string[];
}

/**
 * A create whose data is still being copied (#2450 step 2): the control plane answered 202, and
 * the same call, repeated, finishes the preview once the copy is done.
 */
interface PreviewCopying {
  copying: true;
  scopeId: string;
  versionId: string;
  progress: { pages: number; rows: number; attempt: number };
  /** Seconds to wait before calling again. */
  retryAfter: number;
}

const isCopying = (out: PreviewCreated | PreviewCopying): out is PreviewCopying =>
  (out as PreviewCopying).copying === true;

/** How long `preview create` waits for a copy before giving up, ms: the control plane's own job limit. */
export const PREVIEW_COPY_WAIT_MS = 6 * 3_600_000;

/**
 * How many polls in a row may fail as a gateway or the network fails before `preview create` gives
 * up waiting (#2450). Each one is already retried twice inside `request`, so ten ride out a couple of
 * minutes of a control plane that cannot be reached.
 */
export const PREVIEW_POLL_FAULTS = 10;

export interface PreviewRow {
  scopeId: string;
  tag: string | null;
  versionId: string | null;
  forkedFrom: string | null;
  expiresAt: string | null;
  hostname: string | null;
  url: string | null;
  /** The preview's OIDC callback — what an external issuer would need registered (#1704). */
  callbackUrl?: string | null;
}

/**
 * The lines `preview create` prints about the preview's login and settings
 * (#1704). Every status gets a line, so a preview without a working login is never silent —
 * and one that could not be wired is marked, since its URL still opens.
 */
export function formatPreviewLogin(created: PreviewCreated): string[] {
  const lines: string[] = [];
  const auth = created.auth;
  if (!auth) {
    lines.push(
      '  ⚠ Sign-in: this control plane predates preview logins, so nothing was delivered for one. ' +
        `If the app signs in with OIDC, its callback here is ${oidcCallbackUrl(created.hostname)}.`,
    );
  } else {
    const warn = auth.status === 'unregistered' || auth.status === 'ambiguous' || auth.status === 'unknown' || auth.status === 'unseeded';
    lines.push(`  ${warn ? '⚠ ' : ''}${auth.note}`);
  }
  for (const note of created.notes ?? []) lines.push(`  ${note}`);
  return lines;
}

/**
 * What a seeded preview (`--seed`, `--keep-world`) adds to the output: who can be signed in as and where, or
 * that nobody can. A control plane older than seeded previews ignores the field and answers the login of a
 * clean room (`not-applicable`), so the status, not the request, says whether it was taken. `unseeded` is
 * another thing: the version declares no sample world, so the plane's own note (printed with the login) is
 * the remedy and the plane is not blamed. `failed` is set for every status but `personas`.
 */
export function formatSeededLogin(created: PreviewCreated): { lines: string[]; failed: boolean } {
  const status = created.auth?.status;
  if (status === 'personas') {
    return {
      failed: false,
      lines: [
        `  Sign in at ${created.url} as one of the people listed above: the persona page lists them.`,
        '  It asks for your own Substrat sign-in first, as a member of the app\'s team.',
      ],
    };
  }
  const left = `An empty clean room was left at ${created.url}; delete it with \`substrat preview delete\`.`;
  if (status === 'unseeded') return { failed: true, lines: [`  ${left}`] };
  return {
    failed: true,
    lines: [
      '  ⚠ This control plane did not seed the preview: nobody is seated in it and nobody can sign in. ' +
        `${left} Ask for a control plane that seeds previews.`,
    ],
  };
}

/**
 * Everything `preview create` prints on success, and the exit code. With `--seed` a plane that did not answer
 * `personas` is a failure: the sentence goes to stderr, there is no success tick, and the exit code is 1.
 * `--keep-world` prints the same extra lines but keeps its exit code (0).
 */
export function renderPreviewCreated(
  created: PreviewCreated,
  o: { tag: string; empty: boolean; sample: boolean; seed: boolean; keepWorld: boolean },
): { out: string[]; err: string[]; exitCode: number } {
  const seeded = o.seed || o.keepWorld ? formatSeededLogin(created) : undefined;
  const strict = o.seed && seeded?.failed === true;
  const tick = `preview '${o.tag}' ${created.reused ? 'updated' : 'created'} → ${created.url}`;
  const body = [
    `  scope ${created.scopeId} runs version ${created.versionId} against ${o.empty ? 'an empty clean-room scope' : o.sample ? 'a sample of prod' : 'a fork of prod'}`,
    ...formatPreviewLogin(created),
    ...(seeded?.lines ?? []),
  ];
  if (strict) return { out: [], err: [`✗ ${tick}`, ...body], exitCode: 1 };
  return { out: [`✓ ${tick}`, ...body], err: [], exitCode: 0 };
}

/**
 * One request, and one reader for what a refusal said (#971).
 *
 * `failureMessage` is the CLI's shared reader: a problem document, the deprecated
 * `{ error }` duplicate, and the pre-#113 `{ error, issues }` Zod refusal all arrive as
 * the same message here as they do from `push` or `promote` — so a preview 400 names the
 * field it refused, and which command a builder ran stops changing the shape of the answer.
 */
async function request<T>(
  action: string,
  plane: ControlPlaneBuilderClient,
  path: string,
  init?: RequestInit,
  opts: { retry?: Retry } = {},
): Promise<T> {
  const url = plane.urlFor(path);
  // A transient platform fault (#1918) is one retry away from working, and a CI job nobody
  // watches turns it into a red build. Only the callers that are idempotent by contract opt
  // in; a 4xx or any other status is a definite answer and is never retried. `Retry` says
  // how sure we must be that the first attempt is over before sending a second.
  const attempts = opts.retry ? 1 + RETRY_BACKOFF_MS.length : 1;
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      // The raw exchange: this loop reads each attempt's status and body itself, and a network
      // failure must reach it as the error `fetch` threw, so it can tell the two apart.
      res = await plane.request(path, init);
    } catch (e) {
      // The client refused to send this request at all (it would have carried two credentials):
      // a mistake in the request, not a flaky network, so it is neither retried nor announced
      // as a retry. Keyed on its own class — `fetch` throws `TypeError` for a dropped connection.
      if (e instanceof ControlPlaneUsageError) throw e;
      // A network-level failure (no response at all) is the same transient class as a 502 —
      // for a call that is safe to repeat while the first is still running. A dropped
      // connection can come after the handler started, so a create does not retry on it.
      if (attempt >= attempts || opts.retry !== 'idempotent') throw e;
      await backoff(action, attempt, attempts, `network error: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    let body: string;
    try {
      body = await res.text();
    } catch (e) {
      // `fetch` resolves once headers arrive, so a drop while streaming the body rejects here,
      // not above. Same rule as a failed fetch: only a repeatable call retries. A definite
      // refusal (4xx, 500, 501) keeps its status rather than becoming a read error.
      if (res.ok || TRANSIENT_STATUS.has(res.status)) {
        if (attempt >= attempts || opts.retry !== 'idempotent') throw e;
        await backoff(action, attempt, attempts, `network error: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      body = '';
    }
    if (!res.ok) {
      const ref = /\breference\s*=\s*([a-z0-9]+)/i.exec(body)?.[1];
      if (attempt < attempts && shouldRetry(opts.retry, res.status, body)) {
        await backoff(action, attempt, attempts, `${res.status}${ref ? `, reference = ${ref}` : ''}`);
        continue;
      }
      throw new PreviewCallFailed(
        failureMessage(action, res.status, body) + retriedInFlight(opts.retry, attempt, res.status, body),
        res.status,
        unexplained500(res.status, body),
      );
    }
    return parseJsonBody<T>(body, url);
  }
}

/**
 * How sure a caller needs to be that the failed attempt is OVER before it sends another.
 * - `idempotent`: the call is safe to repeat even while the first is still running (read,
 *   delete, a poll of a background copy) — any transient status will do.
 * - `after-handler-ended`: repeating while the first is still running is NOT useful. A create
 *   whose retry finds its row `provisioning` re-forks only once that create is over — its
 *   own frame marked it failed, or it is past the age bound (#1920) — and otherwise answers
 *   409. A bare 502/504 can be a gateway giving up on a handler that is still forking, so a
 *   retry on it would only read that 409.
 */
type Retry = 'idempotent' | 'after-handler-ended';

function shouldRetry(retry: Retry | undefined, status: number, body: string): boolean {
  if (!retry || !TRANSIENT_STATUS.has(status)) return false;
  if (retry === 'idempotent') return true;
  // 503: the request was refused before a handler ran, or the isolate running it was killed
  // (Cloudflare's 1102, resources exceeded). The redacted-fault shape is what Cloudflare
  // answers when the Worker's own invocation threw. Either way the handler that would still be
  // forking has ended. Anything else (a bare 502/504) may be a timeout in front of a live handler.
  return status === 503 || /\binternal error; reference\s*=\s*[a-z0-9]+/i.test(body);
}

/**
 * The line a RETRIED create adds to an in-flight 409 (#1920). The server refuses a tag whose
 * create is still `provisioning`, and a create that fails in its own request marks its row so
 * the retry is not refused. So a retry that is refused anyway most likely follows an attempt
 * that died without the chance to mark, such as a killed isolate. It can also be a different
 * create for the same tag that is still running.
 */
function retriedInFlight(retry: Retry | undefined, attempt: number, status: number, body: string): string {
  if (retry !== 'after-handler-ended' || attempt === 1 || status !== 409 || !/\bis in progress\b/.test(body)) return '';
  // D-83: a named environment is never refreshed, and the server says so by naming a push as what reclaims it.
  if (/\breclaimed in \d+ min by a push\b/.test(body)) {
    return (
      '\n  The earlier attempt of this create most likely died after its preview row landed; ' +
      'the tag is a named environment, so push again once the time above has passed.'
    );
  }
  return (
    '\n  The earlier attempt of this create most likely died after its preview row landed; ' +
    '--refresh reclaims the tag now.'
  );
}

/** The statuses `explainPlatformFault` calls momentary: the gateway or upstream, not the request. */
const TRANSIENT_STATUS: ReadonlySet<number> = new Set([502, 503, 504]);

/** A preview call the control plane answered with a status this client does not take. */
class PreviewCallFailed extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** A 500 that names no reason (`unexplained500`). */
    readonly unexplained = false,
  ) {
    super(message);
  }
}

/**
 * Whether a 500 says only that something threw (#2450): the control plane's generic answer to a
 * throw it does not map (no `detail`, `code: 'internal'`), or Cloudflare's redacted fault.
 * A 500 that names its reason is a definite answer.
 */
function unexplained500(status: number, body: string): boolean {
  if (status !== 500) return false;
  if (/\binternal error; reference\s*=\s*[a-z0-9]+/i.test(body)) return true;
  try {
    const parsed = JSON.parse(body) as { detail?: unknown; code?: unknown } | null;
    return !parsed?.detail && parsed?.code === 'internal';
  } catch {
    return false;
  }
}

/**
 * Whether a poll failed the way a gateway or the network fails (#2450): a 502–504, no response at
 * all (`fetch` rejects with a `TypeError` for a dropped connection, before or during the body), or a
 * 500 that names no reason. A poll starts nothing, and the next one may find the copy done or the
 * preview served (a fault after a finish's bind is answered as itself).
 */
const pollFaultIsTransient = (e: unknown): boolean =>
  e instanceof PreviewCallFailed ? TRANSIENT_STATUS.has(e.status) || e.unexplained : e instanceof TypeError;
/** The wait before each further attempt — two extra attempts, bounded. */
const RETRY_BACKOFF_MS = [1_000, 3_000] as const;

/** Say the retry happened (one line per attempt, reference kept), then wait. */
async function backoff(action: string, attempt: number, attempts: number, why: string): Promise<void> {
  const wait = RETRY_BACKOFF_MS[attempt - 1]!;
  console.warn(`${action} (${why}); retrying in ${wait / 1000}s (attempt ${attempt + 1} of ${attempts})`);
  await new Promise((resolve) => setTimeout(resolve, wait));
}

/**
 * A preview call's client: the JSON content type on every request (reads and deletes too, as
 * the hand-rolled one sent it), and the stale-CLI nudge off every answer.
 */
const previewPlane = (opts: { controlPlaneUrl: string; header: Record<string, string> }): ControlPlaneBuilderClient =>
  planeFor(opts.controlPlaneUrl, opts.header, { advisory: true, contentType: 'application/json' });

/**
 * Create (or update) a preview. Idempotent on the tag: a second call with the same tag —
 * what a PR *synchronize* triggers — rebinds the new version onto the SAME fork, and the
 * control plane copies the fork's data into that version's deployment first (#1710), so the
 * PR's successive pushes roll their migrations forward on the same data (§4). It says so in
 * a `notes` line. `refresh` forces a clean fork from prod instead.
 *
 * A scope too large to copy in one request is copied in the background (#2450): the control plane
 * answers 202 with how far it got, and this calls again, printing that progress, until the
 * preview is ready.
 */
export async function createPreview(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
  tag: string;
  versionId: string;
  sourceScopeId?: string;
  empty?: boolean;
  ttlHours?: number | null;
  surface?: string;
  refresh?: boolean;
  /** #3232: what a fresh fork copies ({@link parsePreviewCopy}). */
  copy?: PreviewCopy;
  /** How long to wait for a copy that runs in the background (#2450), ms. */
  waitMs?: number;
  /** Default `setTimeout`; a test passes its own. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * #3638: when `tag` names one of the app's environments, the checkpoints this push acknowledges in
   * that environment alone, and the review they answer. Sent on every call, polls included, since the
   * call that binds the version is judged with it.
   */
  acknowledge?: { permissionChange?: boolean; migrationChange?: boolean; review?: { base: string | null; digest: string } };
  /**
   * 25d A: `--keep-world`. A seeded clean room (`seed`, which needs `empty`) whose world build never
   * recorded its end has that build closed and every record kept; nothing is built. Sent on every call,
   * since the call that binds the version is the one that seats.
   */
  keepWorld?: boolean;
  /** `--seed`: the version's own sample world in a clean room, signed in through the persona page. Needs `empty`. */
  seed?: boolean;
}): Promise<PreviewCreated> {
  try {
    return await createPreviewCalls(opts);
  } catch (e) {
    // A refused push to a named environment is answered by binding this same version again: a new
    // push is a new version, which the review the refusal prints was not read for.
    throw await explainEnvironmentRefusal(e, opts, opts.tag,
      `the version is pushed: answer with substrat preview create --tag ${opts.tag} --version-id ${idOf(opts.versionId)}, ` +
        'the --ack-* flags it needs and --review, which binds it without pushing again');
  }
}

async function createPreviewCalls(opts: Parameters<typeof createPreview>[0]): Promise<PreviewCreated> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const waitMs = opts.waitMs ?? PREVIEW_COPY_WAIT_MS;
  const giveUpAt = Date.now() + waitMs;
  /** Why this stopped waiting, and what running it again does: every way the wait ends unfinished. */
  const gaveUp = (why: string, cause?: unknown): Error =>
    new Error(
      `preview create failed: ${why}. Running this command again pushes a new version, whose copy starts over and replaces this one.`,
      cause === undefined ? undefined : { cause },
    );
  let pollMs = 5_000;
  let faults = 0;
  let pages = 0;
  // Whether the last 202 named this create's own version: the call after it continues that copy (a
  // poll), which the control plane never answers by starting another. A 202 naming another push's
  // copy (one being finished) leaves the next call free to start this push's own.
  let polling = false;
  for (let call = 1; ; call++) {
    let out: PreviewCreated | PreviewCopying;
    try {
      out = await request<PreviewCreated | PreviewCopying>(
        'preview create failed',
        previewPlane(opts),
        `/verticals/${encodeURIComponent(opts.slug)}/previews`,
        {
          method: 'POST',
          body: JSON.stringify({
            tag: opts.tag,
            versionId: opts.versionId,
            ...(opts.empty ? { empty: true } : {}),
            ...(opts.sourceScopeId ? { sourceScopeId: opts.sourceScopeId } : {}),
            // `null` (pinned) must reach the wire, so send whenever a value was given — not just truthy.
            ...(opts.ttlHours !== undefined ? { ttlHours: opts.ttlHours } : {}),
            ...(opts.surface ? { surface: opts.surface } : {}),
            // #3232: read by a fresh fork only; a push onto an existing preview carries its data as it is.
            ...(opts.copy ?? {}),
            // The first call only: on a later one it would stop the copy this call started.
            ...(opts.refresh && call === 1 ? { refresh: true } : {}),
            // #3638: every call, since the one that binds the version is judged with it.
            ...(opts.acknowledge ? { acknowledge: opts.acknowledge } : {}),
            ...(opts.seed ? { empty: true, seed: true } : {}),
            ...(opts.keepWorld ? { empty: true, seed: true, keepWorld: true } : {}),
            // #2450 step 2: this client takes a 202 and calls again, so a copy too large for one
            // request runs in the background. A control plane that predates it ignores the field.
            async: true,
            ...(polling ? { poll: true } : {}),
          }),
        },
        // A call that may start a copy converges on the tag: a second call rebinds the same fork,
        // and a create that died half-built is reaped and re-forked, never duplicated. One still
        // being built answers 409 (#1920), so it is retried only once the first handler has ended.
        // A poll (#2450) reads its own job, waits on the call finishing it, or is told the copy is
        // gone, and starts nothing, so it is safe to repeat while another is still running.
        { retry: polling ? 'idempotent' : 'after-handler-ended' },
      );
    } catch (e) {
      // A poll that still fails the way a gateway or the network fails is polled again, inside
      // the wait: one blip among thousands of polls must not end a six-hour copy. A definite
      // answer (a 4xx, a 500 that names its reason) ends it, as does a control plane that stays
      // unreachable.
      if (!polling || !pollFaultIsTransient(e)) throw e;
      const why = e instanceof PreviewCallFailed ? String(e.status) : `network error: ${e instanceof Error ? e.message : String(e)}`;
      if (++faults > PREVIEW_POLL_FAULTS) {
        throw gaveUp(`polling the copy failed ${faults} times in a row (the last: ${why}), so this stopped waiting; the copy may still be running`, e);
      }
      if (Date.now() >= giveUpAt) {
        throw gaveUp(`the preview's data was still being copied after ${Math.round(waitMs / 60_000)} min (${pages} pages when last polled), and the last poll failed (${why})`, e);
      }
      console.warn(`preview create: polling the copy failed (${why}); polling again in ${pollMs / 1000}s (${faults} of ${PREVIEW_POLL_FAULTS})`);
      await sleep(pollMs);
      continue;
    }
    faults = 0;
    if (!isCopying(out)) return out;
    polling = out.versionId === opts.versionId;
    pages = out.progress.pages;
    if (Date.now() >= giveUpAt) {
      throw gaveUp(`the preview's data was still being copied after ${Math.round(waitMs / 60_000)} min (${pages} pages so far)`);
    }
    const attempt = out.progress.attempt > 1 ? `, attempt ${out.progress.attempt}: the source changed while it was read` : '';
    console.warn(`preview create: copying the preview's data (${out.progress.pages} pages, ${out.progress.rows} rows so far${attempt})`);
    pollMs = Math.max(1, out.retryAfter) * 1000;
    await sleep(pollMs);
  }
}

/** Reap a preview by tag. Idempotent: an already-gone preview is a no-op success, so a
 *  PR-close job never fails because the preview was already removed. */
export async function deletePreview(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
  tag: string;
}): Promise<{ deleted: string | null }> {
  return request<{ deleted: string | null }>(
    'preview delete failed',
    previewPlane(opts),
    `/verticals/${encodeURIComponent(opts.slug)}/previews/${encodeURIComponent(opts.tag)}`,
    { method: 'DELETE' },
    // The route answers 200 `{ deleted: null }` for a preview already gone, so a retry after a
    // delete that landed but whose response was lost succeeds rather than failing on a 404.
    { retry: 'idempotent' },
  );
}

export async function listPreviews(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
}): Promise<PreviewRow[]> {
  return request<PreviewRow[]>(
    'preview list failed',
    previewPlane(opts),
    `/verticals/${encodeURIComponent(opts.slug)}/previews`,
    undefined,
    { retry: 'idempotent' },
  );
}

/** Render previews as an aligned table (the `substrat preview ls` output). */
export function formatPreviews(rows: PreviewRow[]): string {
  if (rows.length === 0) return '(no active previews)';
  const width = Math.max(...rows.map((r) => (r.hostname ?? '').length), 1);
  return rows
    .map((r) =>
      [
        (r.tag ?? '?').padEnd(10),
        (r.hostname ?? '(no url)').padEnd(width),
        (r.versionId ?? '?').padEnd(28),
        r.expiresAt ? `expires ${r.expiresAt}` : 'pinned',
      ].join('  '),
    )
    .join('\n');
}

/**
 * An app's environments (D-83, #3530 step 3): production, which every app has and which is what
 * runs, and each name the owner put on a tagged, pinned preview. A command that names no
 * environment means production, so nothing else in the CLI changes.
 */
export async function listEnvironments(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
}): Promise<AppEnvironmentView[]> {
  return request<AppEnvironmentView[]>(
    'environment list failed',
    previewPlane(opts),
    `/verticals/${encodeURIComponent(opts.slug)}/environments`,
    undefined,
    { retry: 'idempotent' },
  );
}

/** Name the app's preview tagged `name` an environment. Idempotent: a name already one is no change. */
export async function defineEnvironment(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
  name: string;
}): Promise<{ environment: AppEnvironmentView; created: boolean }> {
  return request<{ environment: AppEnvironmentView; created: boolean }>(
    'environment add failed',
    previewPlane(opts),
    `/verticals/${encodeURIComponent(opts.slug)}/environments`,
    { method: 'POST', body: JSON.stringify({ name: opts.name }) },
    { retry: 'idempotent' },
  );
}

/**
 * What `environment rm` answers. With `deleteData`, D-83 (#3530): the environment's own script, once
 * its data is gone, is deleted (`scriptDeleted`) or kept with the reason (`scriptKept`).
 */
export interface RemovedEnvironment {
  removed: boolean;
  deleted?: string | null;
  storageStranded?: boolean;
  scriptDeleted?: string;
  scriptKept?: string;
  /** D-83 with K-65: the scripts a listed app's environment left for a newer major. */
  earlierScripts?: { deleted: string[]; kept: string[] };
}

/**
 * Take the name off. The preview stays; `substrat preview delete` reaps it after. #3530 step 4:
 * `deleteData` reaps the preview first, wherever its data is, and then takes the name off: the only
 * way to remove an environment that serves from a script of its own.
 */
export async function removeEnvironment(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
  name: string;
  deleteData?: boolean;
}): Promise<RemovedEnvironment> {
  return request<RemovedEnvironment>(
    'environment rm failed',
    previewPlane(opts),
    `/verticals/${encodeURIComponent(opts.slug)}/environments/${encodeURIComponent(opts.name)}${opts.deleteData ? '?deleteData=true' : ''}`,
    { method: 'DELETE' },
    { retry: 'idempotent' },
  );
}

/**
 * Serve `versionId` on the environment's own script, in place (#3530 step 4). The first serve starts
 * the script and moves the preview's data onto it once; each later one moves only the version, and
 * `preview create --tag <name>` then serves in place too.
 */
export async function serveEnvironment(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
  name: string;
  versionId: string;
  /** #3638: the checkpoints this serve acknowledges, in this environment alone, and the review they answer. */
  acknowledge?: { permissionChange?: boolean; migrationChange?: boolean; review?: { base: string | null; digest: string } };
}): Promise<{ scopeId: string; url: string; versionId: string; notes: string[] }> {
  try {
    return await request<{ scopeId: string; url: string; versionId: string; notes: string[] }>(
      'environment serve failed',
      previewPlane(opts),
      `/verticals/${encodeURIComponent(opts.slug)}/environments/${encodeURIComponent(opts.name)}/serve`,
      { method: 'POST', body: JSON.stringify({ versionId: opts.versionId, ...(opts.acknowledge ? { acknowledge: opts.acknowledge } : {}) }) },
      // A serve repeated lands where the first did: the same script, the same version.
      { retry: 'idempotent' },
    );
  } catch (e) {
    throw await explainEnvironmentRefusal(e, opts, opts.name);
  }
}

/**
 * #3638: a change a named environment's checkpoints wait on, or a review that moved under the
 * acknowledgement (#2333), answered by the diffs against what THAT environment serves (its own
 * script's version, or before its first serve its preview's) and the review token to acknowledge them
 * with. Any other failure is handed back as it was. `answer` is a closing line saying how to re-run.
 */
async function explainEnvironmentRefusal(
  e: unknown,
  opts: { controlPlaneUrl: string; header: Record<string, string>; slug: string; versionId: string },
  name: string,
  answer?: string,
): Promise<unknown> {
  const message = e instanceof Error ? e.message : String(e);
  const checkpoint = message.includes('acknowledge it in this environment');
  if (!(e instanceof PreviewCallFailed) || (!checkpoint && !/\breview\b/.test(message))) return e;
  const env = (await listEnvironments(opts).catch(() => [])).find((x) => !x.production && x.name === name);
  const base = env?.serving?.versionId ?? env?.versionId ?? null;
  const lines = base === null
    ? ['(the version the environment serves could not be read, so there is nothing to diff against)']
    : await explainAgainst(opts, base, {
        permission: message.includes('changes the permission surface'),
        migration: message.includes('changes migrations'),
      }, `the environment '${name}' serves ${idOf(base)}; serving ${idOf(opts.versionId)}.`);
  return new Error(`${message}\n\n${[...lines, ...(answer ? [answer] : [])].join('\n')}`);
}

/**
 * Give the environment connections of its own, or take that back (#3530 step 6). With
 * `own-connections` its scope may make, bind and use connections it owns, never the tenant's; with
 * `recorded-connections` the same, each call answered from its recording and none sent (D-93 Q4); with
 * `none` it is inert again, as every preview is.
 */
export async function setEnvironmentEffects(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
  name: string;
  effects: EnvironmentEffects;
}): Promise<{ name: string; effects: string; changed: boolean; before: string }> {
  return request<{ name: string; effects: string; changed: boolean; before: string }>(
    'environment effects failed',
    previewPlane(opts),
    `/verticals/${encodeURIComponent(opts.slug)}/environments/${encodeURIComponent(opts.name)}/effects`,
    { method: 'PUT', body: JSON.stringify({ effects: opts.effects }) },
    { retry: 'idempotent' },
  );
}

/**
 * Give the environment a scrubbed recording to answer its calls to `target` from while that app has
 * no environment of its name, or take it away with `null` (D-83, #3530).
 */
export async function setEnvironmentPeerRecording(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
  name: string;
  target: string;
  recording: PeerRecording | null;
}): Promise<{ name: string; target: string; recorded: boolean; changed: boolean }> {
  // The target may be `<tenant>/<app>`: its slash stays a path separator, which the route takes whole.
  const path = `/verticals/${encodeURIComponent(opts.slug)}/environments/${encodeURIComponent(opts.name)}/peer-recordings/` +
    opts.target.split('/').map(encodeURIComponent).join('/');
  return request<{ name: string; target: string; recorded: boolean; changed: boolean }>(
    'environment record failed',
    previewPlane(opts),
    path,
    opts.recording === null ? { method: 'DELETE' } : { method: 'PUT', body: JSON.stringify({ recording: opts.recording }) },
    { retry: 'idempotent' },
  );
}

/** Keep a scrubbed recording of the connector `provider` for the environment, or take it away with `null` (D-93 Q3). */
export async function setEnvironmentConnectorRecording(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
  name: string;
  provider: string;
  recording: ConnectorRecording | null;
}): Promise<{ name: string; provider: string; recorded: boolean; changed: boolean }> {
  return request<{ name: string; provider: string; recorded: boolean; changed: boolean }>(
    'environment connector-recording failed',
    previewPlane(opts),
    `/verticals/${encodeURIComponent(opts.slug)}/environments/${encodeURIComponent(opts.name)}/connector-recordings/${encodeURIComponent(opts.provider)}`,
    opts.recording === null ? { method: 'DELETE' } : { method: 'PUT', body: JSON.stringify({ recording: opts.recording }) },
    { retry: 'idempotent' },
  );
}

/**
 * Pair the environment's calls to `target` with `target`'s environment `pair`, whatever its name, or by
 * name again with `null` (D-83, #3530). Making one is refused by a control plane not switched to.
 */
export async function setEnvironmentPeerPair(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
  name: string;
  target: string;
  pair: string | null;
}): Promise<{ name: string; target: string; pair: string | null; changed: boolean; before: string | null }> {
  // The target may be `<tenant>/<app>`: its slash stays a path separator, which the route takes whole.
  const path = `/verticals/${encodeURIComponent(opts.slug)}/environments/${encodeURIComponent(opts.name)}/peer-pairs/` +
    opts.target.split('/').map(encodeURIComponent).join('/');
  return request<{ name: string; target: string; pair: string | null; changed: boolean; before: string | null }>(
    'environment pair failed',
    previewPlane(opts),
    path,
    opts.pair === null ? { method: 'DELETE' } : { method: 'PUT', body: JSON.stringify({ environment: opts.pair }) },
    { retry: 'idempotent' },
  );
}

/** What the plane answered a setting's write: `secret` when the key is held sealed, and never its value. */
export interface EnvironmentSettingResult {
  name: string;
  key: string;
  set: boolean;
  changed: boolean;
  secret?: boolean;
  delivered?: boolean;
  /** On an unset: whether the running app confirmed it no longer holds the environment's own value. */
  removedFromApp?: boolean;
  /** On an unset: the running app was given production's value in its place, for a key it carries. */
  fromProduction?: boolean;
  note?: string;
}

/**
 * What `substrat environment unset` prints: the control plane's answer as it is, whether the running app
 * took the value off and what it holds now, or that it still holds it and what to do. Never a value.
 */
export function unsetMessage(r: EnvironmentSettingResult): string {
  const own = r.changed ? `'${r.name}' no longer has its own ${r.secret ? 'secret ' : ''}'${r.key}'` : `'${r.name}' has no '${r.key}' of its own`;
  if (r.fromProduction) return `✓ ${own}; the running app now has production's value`;
  if (r.removedFromApp) return `✓ ${own}, and the running app no longer holds it`;
  if (r.removedFromApp === false) return `! ${own}: ${r.note ?? 'the running app did not confirm it no longer holds it; set a new value to replace it'}`;
  // A control plane that does not say what the running app holds.
  return `${r.changed ? '✓' : '='} ${own}. ${r.note ?? 'Whether the running app still holds it was not said'}`;
}

/**
 * Give the environment its own value for a setting the app declares, or stop delivering it with `null`
 * (D-83, #3530). Refused for a key the version it serves does not declare, or declares a model choice. A
 * key it declares secret is sealed before it is stored, and refused when `typed` says the value was
 * written on the command line. `delivered` says whether the running environment took it now; held either way.
 */
export async function setEnvironmentSetting(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
  name: string;
  key: string;
  value: string | null;
  typed?: boolean;
}): Promise<EnvironmentSettingResult> {
  const path = `/verticals/${encodeURIComponent(opts.slug)}/environments/${encodeURIComponent(opts.name)}/settings/${encodeURIComponent(opts.key)}`;
  return request<EnvironmentSettingResult>(
    'environment setting failed',
    previewPlane(opts),
    path,
    opts.value === null ? { method: 'DELETE' } : { method: 'PUT', body: JSON.stringify({ value: opts.value, ...(opts.typed ? { secret: false } : {}) }) },
    { retry: 'idempotent' },
  );
}

/** Render environments as an aligned table (the `substrat environment ls` output). Production first. */
export function formatEnvironments(rows: AppEnvironmentView[]): string {
  const width = Math.max(...rows.map((r) => r.name.length), 4);
  return rows
    .map((r) =>
      [
        r.name.padEnd(width),
        r.production
          ? `production · ${r.scopeIds.length} install${r.scopeIds.length === 1 ? '' : 's'}`
          : r.scopeIds.length === 0
            ? '(its preview is being replaced)'
            : `${r.hostname ?? '(no url)'}  ${r.versionId ?? '?'}${r.serving ? '  own script' : ''}${r.effects === 'own-connections' ? '  own connections' : r.effects === 'recorded-connections' ? '  recorded connections' : ''}` +
              `${r.peerRecordings?.length ? `  recorded: ${r.peerRecordings.join(', ')}` : ''}` +
              `${r.connectorRecordings?.length ? `  connector recordings: ${r.connectorRecordings.join(', ')}` : ''}` +
              `${r.peerPairs && Object.keys(r.peerPairs).length ? `  paired: ${Object.entries(r.peerPairs).map(([app, env]) => `${app}→${env}`).join(', ')}` : ''}` +
              `${r.settings && Object.keys(r.settings).length ? `  settings: ${Object.keys(r.settings).join(', ')}` : ''}` +
              `${r.secrets?.length ? `  secrets: ${r.secrets.join(', ')}` : ''}`,
      ].join('  '),
    )
    .join('\n');
}

/**
 * Parse a `--ttl` value like `72h`, `3d`, or a bare number of hours → hours. The literal
 * `none`/`pinned` returns `null` — a preview kept alive until it is deliberately deleted
 * (a long-lived `--tag dev` environment), distinct from `undefined` = the 72h default.
 */
export function parseTtlHours(raw: string | undefined): number | null | undefined {
  if (!raw) return undefined;
  const t = raw.trim().toLowerCase();
  if (t === 'none' || t === 'pinned') return null;
  const m = /^(\d+)\s*([hd])?$/.exec(t);
  if (!m) throw new Error(`invalid --ttl '${raw}' — use e.g. 72h, 3d, or none`);
  const n = Number(m[1]);
  return m[2] === 'd' ? n * 24 : n;
}

/** #3232: what a fresh fork copies, as `preview create` sends it. */
export interface PreviewCopy {
  sample?: number;
  maxRows?: number;
  sampleOverCap?: number;
}

/** The largest `--sample` the control plane takes (`SCOPE_DUMP_SAMPLE_MAX_ROWS`). */
const SAMPLE_MAX = 100_000;

/**
 * Parse `--sample <n>`, `--max-rows <n>` and `--sample-over-cap <n>` (#3232), before anything is
 * pushed, so a mistyped flag costs no build:
 * - `--sample <n>`: copy a sample, the newest n rows of each table and what they reference.
 * - `--max-rows <n>`: refuse a fork whose copy would move more than n rows, estimated first.
 * - `--sample-over-cap <n>`: with `--max-rows`, copy a sample of n instead of being refused.
 * An empty value is no flag, so a workflow can pass an unset repository variable straight through.
 */
export function parsePreviewCopy(raw: { sample?: string; maxRows?: string; sampleOverCap?: string; empty?: boolean }): PreviewCopy {
  const count = (name: string, value: string | undefined, max?: number): number | undefined => {
    if (value === undefined || value.trim() === '') return undefined;
    const n = Number(value.trim());
    if (!Number.isSafeInteger(n) || n < 1 || (max !== undefined && n > max)) {
      throw new Error(`invalid ${name} '${value}': a whole number from 1${max === undefined ? '' : ` to ${max}`}`);
    }
    return n;
  };
  const sample = count('--sample', raw.sample, SAMPLE_MAX);
  const maxRows = count('--max-rows', raw.maxRows);
  const sampleOverCap = count('--sample-over-cap', raw.sampleOverCap, SAMPLE_MAX);
  const copy: PreviewCopy = {
    ...(sample === undefined ? {} : { sample }),
    ...(maxRows === undefined ? {} : { maxRows }),
    ...(sampleOverCap === undefined ? {} : { sampleOverCap }),
  };
  if (raw.empty && Object.keys(copy).length > 0) throw new Error('--sample, --max-rows and --sample-over-cap shape a fork; --empty copies nothing');
  if (sampleOverCap !== undefined && maxRows === undefined) throw new Error('--sample-over-cap needs --max-rows: it is what a fork over the cap copies');
  if (sampleOverCap !== undefined && sample !== undefined) throw new Error('pass --sample (always a sample) or --sample-over-cap (a sample only over --max-rows), not both');
  return copy;
}
