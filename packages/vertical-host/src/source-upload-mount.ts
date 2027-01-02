/**
 * The app's side of an upload straight to the customer's own storage (#4315, `docs/rfc/source-item-presign.md`
 * §5.1), in one mount beside {@link mountSourceItemOpen}, so no app writes five near-identical routes
 * and gets one rule wrong:
 *
 *   POST <path with :step>     e.g. /api/files/upload/start, …/parts, …/status, …/complete, …/abort
 *
 * Each call runs the app's own operation for that step AS the signed-in person (which checks the key
 * the app declared, `sourceWrites`, and mints a proof: `ctx.sourceItems.mintUpload` for `start`,
 * `continueUpload` for the rest), hands the proof to the platform (`uploadSourceItem`) and answers what
 * the platform answered, as JSON with `Cache-Control: no-store`. The helper adds no permission and no
 * switch: the operations check, and the platform's own switch decides whether anything answers.
 *
 * Refused before any operation runs, so nothing is minted and no cap is spent:
 * - an `Authorization` header: a browser session only, never a token an agent or a script holds (403,
 *   `source_link_delegation`);
 * - anything but `Sec-Fetch-Site: same-origin`, a missing header included. A `GET` the person types may
 *   have no such header and take a one-use token; a `POST` from the app's own page always has one, and
 *   has no token to fall back on (403, `source_open_cross_site`);
 * - a person who is not signed in (401), before the body is read, so an anonymous caller makes the host read nothing;
 * - a body that is not JSON, or larger than `maxBodyBytes` (400 `validation_failed`, `body_too_large`), counted as
 *   it is read, so a body sent in chunks with no length is stopped at the cap too;
 * - a `parts` or `complete` body outside the platform's schema, and an unknown step.
 *
 * The operations take `{ sessionId }` for every step but `start`, which takes the body the browser sent
 * (the app's own shape: the folder, the name, the size, the type). The `complete` operation may answer its
 * proof with a `folder` (`{ directory, name }`), derived from the folder's id as it is now: the platform then
 * completes only into the folder the upload was started for, and a mismatch is a refusal that leaves the
 * upload open (abort it with the `abort` step). The browser never supplies it. Declare all five `mcp: false`: an
 * upload proof is for the browser's own session, and the MCP mount withholds an answer carrying one.
 *
 * A refusal is a problem document with the platform's code and its `source_*` reason (and `Retry-After`
 * over a cap). Never a link, and never the platform's detail text.
 */
import type { Context, Env, Hono } from 'hono';
import {
  PROBLEM_CONTENT_TYPE,
  SOURCE_READ_REASON,
  sourceUploadFolder,
  sourceUploadRelayRequest,
  sourceUploadStep,
  substratError,
  type SourceUploadProof,
  type SourceUploadRelayRequest,
  type SourceUploadRelayResult,
  type SourceUploadStep,
} from '@substrat-run/contracts';
import { isSubstratError } from '@substrat-run/contracts';
import { uploadSourceItem, ConnectionRequestError, type ConnectionReadAccess } from './connections.js';
import { reaching } from './platform-reach.js';
import { problemFor, withRequestIdMember } from './errors.js';
import type { SourceOpenPerson } from './source-open.js';

type Awaitable<T> = T | Promise<T>;

/** One upload step made by the door's platform call: what `uploadSourceItem` takes less the tenant, the scope and the access. */
export type SourceUploadRelay<E extends Env = Env> = <S extends SourceUploadStep>(
  c: Context<E>,
  step: S,
  request: Omit<SourceUploadRelayRequest<S>, 'tenantId' | 'scopeId'>,
) => Promise<SourceUploadRelayResult<S>>;

export interface SourceUploadMountOptions<E extends Env = Env> {
  /** The route's path. Must name `:step`. */
  path: string;
  /** The signed-in person from the browser session, or null (401). Never from a bearer token. */
  person: (c: Context<E>) => Awaitable<SourceOpenPerson | null>;
  /** The app's operation for each step. `start` answers a mint's proof; the rest a `continueUpload` proof. */
  operations: Record<SourceUploadStep, string>;
  /** How the worker reaches the platform (`CONTROL_PLANE_URL`). Not needed with `relay`. */
  access?: (c: Context<E>) => ConnectionReadAccess;
  /**
   * Where each step is made, for routes that run in their facet, which have no network: the door's
   * `door.platform.uploadSourceItem`. The platform holds the tenant and scope, so the request names neither.
   * Left out, the step is made from the worker with `access`, as always.
   */
  relay?: SourceUploadRelay<E>;
  /** The largest body accepted, in bytes. 1 MiB by default: a completion may report 10 000 ETags. */
  maxBodyBytes?: number;
}

/** The default `maxBodyBytes`. */
export const SOURCE_UPLOAD_BODY_MAX_BYTES = 1024 * 1024;

const proofOf = (answer: unknown, step: SourceUploadStep): SourceUploadProof => {
  const p = answer as Partial<SourceUploadProof> | null;
  if (!p || typeof p.proof !== 'string' || typeof p.sessionId !== 'string' || typeof p.connectionId !== 'string' || (step === 'start' && !p.target)) {
    throw substratError('internal', `the ${step} operation did not answer an upload proof (ctx.sourceItems.${step === 'start' ? 'mintUpload' : 'continueUpload'})`);
  }
  // A complete proof's folder is the app's word, from its own folder: malformed is the app's fault, not the browser's.
  if (p.folder !== undefined && !sourceUploadFolder.safeParse(p.folder).success) {
    throw substratError('internal', `the ${step} operation answered a folder that is not a directory and a name`);
  }
  return p as SourceUploadProof;
};

/** Mount the upload route (§5.1). */
export function mountSourceUpload<E extends Env>(app: Hono<E>, options: SourceUploadMountOptions<E>): void {
  if (!options.path.includes(':step')) {
    throw new Error(`mountSourceUpload: the path '${options.path}' names no :step — the route is named by the upload's step`);
  }
  if (options.relay === undefined && options.access === undefined) {
    throw new Error('mountSourceUpload: name `relay` (routes that run in their facet, door.platform.uploadSourceItem) or `access` (a worker, CONTROL_PLANE_URL) — the route has no way to reach the platform');
  }
  const maxBytes = options.maxBodyBytes ?? SOURCE_UPLOAD_BODY_MAX_BYTES;
  app.post(options.path, async (c) => {
    const headers: Record<string, string> = { 'cache-control': 'no-store' };
    try {
      if (c.req.header('authorization') !== undefined) {
        throw substratError('forbidden', 'Uploading takes a browser session, not a token.', { reason: SOURCE_READ_REASON.linkDelegation });
      }
      if (c.req.header('sec-fetch-site') !== 'same-origin') {
        throw substratError('forbidden', 'An upload is made from this app, not from another site.', { reason: SOURCE_READ_REASON.openCrossSite });
      }
      const step = sourceUploadStep.safeParse(c.req.param('step' as never));
      if (!step.success) throw substratError('not_found', 'No such step.');
      if (!/^application\/json(\s*;|$)/i.test(c.req.header('content-type') ?? '')) {
        throw substratError('validation_failed', 'The body is JSON.');
      }
      const person = await options.person(c);
      if (!person) throw substratError('unauthenticated', 'Sign in to upload a file.');
      const declared = Number(c.req.header('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) throw substratError('validation_failed', 'The body is too large.', { reason: 'body_too_large' });
      const raw = await readCapped(c.req.raw, maxBytes);
      let body: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(new TextDecoder().decode(raw));
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
        body = parsed as Record<string, unknown>;
      } catch {
        throw substratError('validation_failed', 'The body is a JSON object.');
      }
      // The shapes the platform takes, judged before anything is minted: a bad body spends nothing.
      const sessionId = body.sessionId;
      if (step.data !== 'start' && (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 64)) {
        throw substratError('validation_failed', 'Name the upload by its sessionId.');
      }
      const parts = step.data === 'parts' ? sourceUploadRelayRequest.parts.shape.parts.safeParse(body.parts) : undefined;
      if (parts && !parts.success) throw substratError('validation_failed', 'parts is a list of up to 100 part numbers.');
      const etags = step.data === 'complete' && body.etags !== undefined ? sourceUploadRelayRequest.complete.shape.etags.safeParse(body.etags) : undefined;
      if (etags && !etags.success) throw substratError('validation_failed', 'etags is a list of part numbers and ETags.');

      const proof = proofOf(await person.invoke<unknown>(options.operations[step.data], step.data === 'start' ? body : { sessionId }), step.data);
      // With `relay` the platform holds the address, so `access` is not asked, as `mountSourceItemOpen` does.
      const access = options.relay === undefined ? options.access?.(c) : undefined;
      const common = { ...(access ?? ({ controlPlaneUrl: undefined } as unknown as ConnectionReadAccess)), tenantId: person.tenantId, scopeId: person.scopeId, proof: proof.proof, connectionId: proof.connectionId };
      const answer = await reaching(() => relayStep(step.data, common, relayFor(options.relay, c), {
        sessionId: proof.sessionId,
        target: proof.target,
        folder: proof.folder,
        parts: parts?.success ? parts.data : undefined,
        etags: etags?.success ? etags.data : undefined,
      }));
      return c.json(answer as object, 200, headers);
    } catch (err) {
      // The platform's refusal is answered by its code and reason alone: no detail text, no link.
      let answered: unknown = err;
      if (err instanceof ConnectionRequestError) {
        answered = substratError(err.problemCode ?? 'unavailable', 'The upload step was refused.', err.problemReason === undefined ? undefined : { reason: err.problemReason });
        if (err.retryAfterSeconds !== undefined) headers['retry-after'] = String(Math.ceil(err.retryAfterSeconds));
      }
      const { status, body } = problemFor(answered, c.req.path.replace(/\/[^/]*$/, '/…'));
      return c.body(JSON.stringify(withRequestIdMember(body, c)), status, { ...headers, 'content-type': PROBLEM_CONTENT_TYPE });
    }
  });
}

/** The request's body, read as it arrives and stopped at `max` bytes, with or without a declared length. */
async function readCapped(request: Request, max: number): Promise<Uint8Array> {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw substratError('validation_failed', 'The body is too large.', { reason: 'body_too_large' });
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** A refusal that crossed the door's handle, as the refusal the direct call raises, so one rule answers both. */
function relayFor<E extends Env>(relay: SourceUploadRelay<E> | undefined, c: Context<E>): ((step: SourceUploadStep, request: object) => Promise<unknown>) | undefined {
  if (relay === undefined) return undefined;
  return async (step, request) => {
    try {
      return await (relay as (c: Context<E>, step: SourceUploadStep, request: object) => Promise<unknown>)(c, step, request);
    } catch (err) {
      if (!isSubstratError(err)) throw err;
      const { reason, retryAfter } = err.extensions as { reason?: unknown; retryAfter?: unknown };
      throw new ConnectionRequestError(
        'the platform refused the upload step',
        err.status,
        err.code,
        typeof reason === 'string' ? reason : undefined,
        typeof retryAfter === 'number' ? retryAfter : undefined,
      );
    }
  };
}

type Common = ConnectionReadAccess & { tenantId: never; scopeId: never; proof: string; connectionId: string };
async function relayStep(
  step: SourceUploadStep,
  common: object,
  via: ((step: SourceUploadStep, request: object) => Promise<unknown>) | undefined,
  more: { sessionId: string; target: SourceUploadProof['target']; folder: SourceUploadProof['folder']; parts: unknown; etags: unknown },
): Promise<unknown> {
  const base = { ...(common as Common), sessionId: more.sessionId };
  // What each step adds to the proof's own fields.
  const extra: Record<SourceUploadStep, object> = {
    start: { target: more.target },
    parts: { parts: more.parts },
    status: {},
    complete: { ...(more.etags ? { etags: more.etags } : {}), ...(more.folder ? { folder: more.folder } : {}) },
    abort: {},
  };
  if (via !== undefined) {
    // The platform holds the tenant and the scope, and the address: the request names none of them.
    const { tenantId: _tenant, scopeId: _scope, controlPlaneUrl: _url, fetchImpl: _fetch, ...request } = base;
    return via(step, { ...request, ...extra[step] });
  }
  return uploadSourceItem(step, { ...base, ...extra[step] } as never);
}
