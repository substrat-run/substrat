import { projectRepositoryStatus, z, BUILD_ID_HEADER, BUILT_FOR_SCOPE_HEADER, KEEPS_PLACE_HEADER, PLATFORM_SWITCHES_HEADER, platformSwitchesHeaderValue, PUSHED_BY_HEADER, heldSourceIndex, hostedChanges, inlineSourceBytes, repositoryAssociationResult, SOURCE_STREAM_END, SOURCE_STREAM_TYPE, sourceBuildAccepted, sourceBuilderToolchain, sourceBuildRecord, sourceBuildRequest, sourceBuildResult, type BuiltSource, type SourceBuildRequest, type SourceBuildService, type SourcePush } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { facetApps, selectsApp } from './scope-facets-setting.js';

type PlatformSwitchValues = Parameters<typeof platformSwitchesHeaderValue>[0];

/**
 * The largest submitted snapshot a build is accepted for when the request is read whole, counted as
 * `SOURCE_BYTES_MAX` counts it (its files' base64). The builder then holds the snapshot parsed while
 * it keeps it, and a 32.6 MB one reset its agent before it answered, twice. A client that sends the
 * snapshot last has it streamed instead (`SourceBuildService.acceptStream`), at any size the contract
 * allows; this bound is for one that does not, whose build runs while it waits, and for the staff
 * route, which has no waiting caller and refuses it. A quarter of the size that failed, and several
 * times a project `npm create substrat` hands out.
 */
export const ACCEPTED_SOURCE_BYTES_MAX = 8 * 1024 * 1024;

/**
 * D-66: the name a build with no owning tenant is kept under, an app the platform itself owns. The waited-for
 * path already sent it to the builder as its tenant; an accepted build is kept and followed under it too. It
 * is no tenant id (those are ULIDs), so no tenant row is ever read for it and none is metered, and it is
 * reached by a push from staff alone, never by a tenant's credential.
 */
export const PLATFORM_BUILD_TENANT = 'platform';

/**
 * The largest deploy request, as sent, that the deploy route reads whole to judge whether its build
 * can be accepted, when its client sends the snapshot last and asks for `Prefer: respond-async`. The
 * accepted bound counts a snapshot's base64 alone, while a request carries its paths, JSON framing
 * and scalars too, so one sized by the snapshot alone would stream a tree of many long paths whose
 * base64 is within the bound, and build it while its caller waits. Twice the bound plus 1 MiB covers
 * that overhead. A request this size read whole held well under the control plane's memory limit
 * when measured (#4186). A larger one streams to the builder unread and builds while its caller waits.
 */
export const ACCEPTED_SOURCE_REQUEST_BYTES_MAX = 2 * ACCEPTED_SOURCE_BYTES_MAX + 1024 * 1024;

/**
 * The largest deploy request the control plane reads whole: one whose client does not send its
 * snapshot last (`SOURCE_SNAPSHOT_HEADER`), a CLI older than 0.85.2 or any other client. Read whole,
 * the body is held as text and then parsed, and a push of about 35 MB took that past the 128 MB
 * isolate (Cloudflare 1102). A larger request is refused with 413 before it is read, telling its
 * caller to upgrade the CLI, which streams the snapshot through instead (`SOURCE_REQUEST_BYTES_MAX`).
 */
export const BUFFERED_SOURCE_REQUEST_BYTES_MAX = 24 * 1024 * 1024;

/**
 * The refusal of a deploy request too large to read whole, as its caller reads it. A client that did
 * not send its snapshot last is told to upgrade the CLI, which does. One that did was read whole
 * because this control plane cannot stream a build (its build service has no `buildStream`), and
 * an upgrade changes nothing for it, so it is told that instead.
 */
export function bufferedSourceRequestRefusal(limit: number, sentLast: boolean): ControlPlaneError {
  return new ControlPlaneError(413, sentLast
    ? `the source request is over ${limit} bytes, the most this control plane reads whole, and it cannot stream a build's snapshot; push a smaller source, or push to a control plane whose build service streams`
    : `the source request is over ${limit} bytes, the most the platform reads whole; upgrade @substrat-run/cli to 0.85.2 or later, which sends the snapshot last so the platform streams it to the builder instead of holding it`);
}

/**
 * A request body read whole as text, and refused with {@link bufferedSourceRequestRefusal} the
 * moment more than `limit` bytes have arrived, so a body with no declared length (chunked) is never
 * held past the bound either. A declared length over it is the caller's to refuse before calling this.
 */
export async function boundedRequestText(body: ReadableStream<Uint8Array> | null, limit: number, sentLast: boolean): Promise<string> {
  if (!body) return '';
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let read = 0;
  let text = '';
  for (let r = await reader.read(); !r.done; r = await reader.read()) {
    read += r.value.byteLength;
    if (read > limit) {
      await reader.cancel().catch(() => {});
      throw bufferedSourceRequestRefusal(limit, sentLast);
    }
    text += decoder.decode(r.value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * What `ACCEPTED_SOURCE_BYTES_MAX` is judged against: a submitted snapshot's inline base64, 0 for a
 * pinned revision. A held file (#4196) is not kept with the snapshot, so it counts nothing.
 */
export function submittedSourceBytes(request: SourceBuildRequest): number {
  return request.snapshot ? inlineSourceBytes(request.snapshot.files) : 0;
}

/**
 * A submitted request body judged by the contract, without keeping what it parsed to: the request
 * with its snapshot left out, and the snapshot's size as {@link submittedSourceBytes} counts it.
 * The body itself still holds the snapshot, and is what a build forwards (`SourceBuildService.build`'s
 * `received`), so the deploy route holds a snapshot of tens of MB once rather than twice. Not async,
 * so the parsed copy is garbage the moment it returns.
 */
export function judgedSourceBuildRequest(received: string): { request: SourceBuildRequest; submittedBytes: number } {
  const parsed = sourceBuildRequest.parse(JSON.parse(received));
  return { request: { ...parsed, snapshot: undefined }, submittedBytes: submittedSourceBytes(parsed) };
}

/**
 * A build that stopped before the builder could answer for it (#2931). The message is the
 * reviewed sentence the caller reads; `diagnostic` is the runtime's own text, unreviewed, so it
 * goes on the row only staff read.
 */
export class SourceBuildInterrupted extends ControlPlaneError {
  constructor(status: number, message: string, readonly diagnostic: string) {
    super(status, message);
  }
}

/**
 * The switches as a build of `app` meets them: `SCOPE_FACETS` may name apps (`facetApps`), and is on for a
 * build only where it names the app built, or every app. A request that builds none is told the latter.
 */
function switchesFor(switches: PlatformSwitchValues, app: string | undefined): PlatformSwitchValues {
  const scopes = facetApps(switches.SCOPE_FACETS);
  return { ...switches, SCOPE_FACETS: scopes.state === 'selected' && selectsApp(scopes.apps, app) ? 'on' : undefined };
}

/** Private service transport. An absent binding fails closed; it never accepts local bundles. */
export function sourceBuildService(
  service: { fetch(request: Request): Promise<Response> } | undefined,
  token: string | undefined,
  // The control plane's own environment: which of the platform's switches are on is sent with every request,
  // so the build service can refuse one it is not set for before it builds (PLATFORM_SWITCHES_HEADER).
  switches?: PlatformSwitchValues,
): SourceBuildService {
  const request = async (tenantId: string, path: string, init?: RequestInit, builtForScope?: string, app?: string): Promise<Response> => {
    if (!service || !token) throw new ControlPlaneError(503, 'platform source builds are not configured');
    return service.fetch(new Request(`https://builder/internal/${path}`, {
      ...init,
      headers: {
        ...Object.fromEntries(new Headers(init?.headers)),
        'x-service-token': token,
        'x-substrat-tenant': tenantId,
        ...(switches ? { [PLATFORM_SWITCHES_HEADER]: platformSwitchesHeaderValue(switchesFor(switches, app)) } : {}),
        ...(builtForScope ? { [BUILT_FOR_SCOPE_HEADER]: builtForScope } : {}),
      },
    }));
  };
  /** A build for a scope keeps its place until `over` (#4443). */
  const keepsPlace = (builtForScope: string | undefined): Record<string, string> => (builtForScope ? { [KEEPS_PLACE_HEADER]: '1' } : {});
  /** A scope's studio workspace (D-94): asked whether anything runs in it, or deleted. */
  const workspace = async (method: 'GET' | 'DELETE', tenantId: string, scopeId: string): Promise<void> => {
    // Nothing was ever built through a service this control plane was not given.
    if (!service || !token) return;
    const response = await request(tenantId, 'workspace', { method }, scopeId);
    if (response.ok) return;
    // A 404 is a builder from before this route, which may hold the workspace all the same: a failure to repeat.
    const problem = await response.json().catch(() => null) as { detail?: string } | null;
    throw new ControlPlaneError(response.status >= 500 || response.status === 404 ? 502 : response.status, problem?.detail ?? 'the build service did not answer for the workspace');
  };
  /** A tenant's own studio workspace (#4379): listed, or deleted once the builder finds the tenant reaped. */
  const tenantWorkspace = async (method: 'GET' | 'DELETE', tenantId: string): Promise<Response> => {
    const response = await request(tenantId, 'tenant-workspace', { method, signal: AbortSignal.timeout(30_000) });
    if (response.ok) return response;
    // A 404 is a builder from before this route, which holds the workspace all the same: a failure to repeat.
    const problem = await response.json().catch(() => null) as { detail?: string } | null;
    throw new ControlPlaneError(response.status >= 500 || response.status === 404 ? 502 : response.status, problem?.detail ?? 'the build service did not answer for the tenant\u2019s workspace');
  };
  const reached = async (tenantId: string, sent: Promise<Response>): Promise<Response> => {
    try {
      return await sent;
    } catch (e) {
      if (e instanceof ControlPlaneError) throw e;
      // The service binding rejects when the builder's isolate dies mid-build. The caller reads the
      // sentence; the underlying message is logged and kept for staff, never answered.
      const detail = e instanceof Error ? e.message : String(e);
      console.error('source-build.connection-failed', { tenantId, detail });
      throw new SourceBuildInterrupted(502, 'the build service connection failed before it answered', detail);
    }
  };
  /** A builder's failed answer: its sentence, and the runtime's text for staff when it sent one (#2931). */
  const failed = async (response: Response, status: number, fallback: string): Promise<never> => {
    const problem = await response.json().catch(() => null) as { detail?: string; diagnostic?: unknown } | null;
    const detail = problem?.detail ?? fallback;
    if (typeof problem?.diagnostic === 'string') throw new SourceBuildInterrupted(status, detail, problem.diagnostic);
    throw new ControlPlaneError(status, detail);
  };
  const release = async (tenantId: string, sent: Promise<Response>, revision: string | undefined): Promise<BuiltSource> => {
    const response = await reached(tenantId, sent);
    if (!response.ok) return failed(response, response.status, 'platform build service failed');
    let form: FormData;
    try { form = await response.formData(); } catch { throw new ControlPlaneError(502, 'build service returned an invalid multipart release'); }
    const result = form.get('buildResult');
    if (typeof result !== 'string') throw new ControlPlaneError(502, 'build service returned no release identity');
    let decoded: unknown;
    try { decoded = JSON.parse(result); } catch { throw new ControlPlaneError(502, 'build service returned an invalid release identity'); }
    const metadata = sourceBuildResult.safeParse(decoded);
    if (!metadata.success) throw new ControlPlaneError(502, 'build service returned an invalid release identity');
    if (revision && metadata.data.revision !== revision) throw new ControlPlaneError(502, 'build service did not build the requested source revision');
    form.delete('buildResult');
    return { form, ...metadata.data };
  };
  /**
   * Where a build is sent to be accepted. One for a scope has a path of its own (D-94): a builder from
   * before it keeps the scope would accept the build and hand its release over as the tenant's, outside
   * the scope's bounds, and answers this path 404 instead.
   */
  const acceptPath = (push: SourcePush): string => (push.builtForScope ? 'scope-builds' : 'builds');
  /** The builder's answer to a build it was sent to accept. */
  const acceptedBy = async (tenantId: string, sent: Promise<Response>) => {
    const response = await reached(tenantId, sent);
    if (response.status !== 202) {
      await failed(response, response.status >= 500 || response.ok ? 502 : response.status, 'the build service did not accept the build');
    }
    const accepted = sourceBuildAccepted.safeParse(await response.json().catch(() => null));
    if (!accepted.success) throw new ControlPlaneError(502, 'the build service answered an accepted build in a shape this control plane does not know');
    return accepted.data;
  };
  return {
    // Not async: an async frame keeps its locals alive across every await, so `input` and its
    // serialisation would be held for the whole build. Here the request, snapshot and all, goes into
    // the outgoing body once, and only the response and the revision wait. Given the request as it was
    // received, those bytes go on as they came, inside the envelope, in one Blob, and `input` is read
    // for its revision alone: serialising a parsed snapshot again held it three times over at once,
    // which a push of about 34 MB took past the control plane's memory limit. The builder parses the
    // body with the same schema, so it builds what serialising `input` would have sent.
    build(tenantId, slug, input, received, builtForScope): Promise<BuiltSource> {
      const body = received === undefined
        ? JSON.stringify({ slug, request: input })
        : new Blob([`{"slug":${JSON.stringify(slug)},"request":`, received, '}']);
      const sent = request(tenantId, 'build', { method: 'POST', headers: { 'content-type': 'application/json', ...keepsPlace(builtForScope) }, body }, builtForScope, slug);
      return release(tenantId, sent, input.revision);
    },
    // The request streams through inside the envelope, the scalars this control plane judged the
    // push by beside it, which the builder compares with its own parse of the same bytes. The
    // envelope's closing brace is written only once `body` ends whole, so a body its caller refused
    // midway (`streamedSourceBody`) never reads as complete JSON to the builder.
    buildStream(tenantId, slug, scalars, body, builtForScope): Promise<BuiltSource> {
      const encoder = new TextEncoder();
      const enveloped = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`{"slug":${JSON.stringify(slug)},"scalars":${JSON.stringify(scalars)},"request":`));
        },
        flush(controller) {
          controller.enqueue(encoder.encode('}'));
        },
      }));
      const sent = request(tenantId, 'build', {
        method: 'POST', headers: { 'content-type': 'application/json', ...keepsPlace(builtForScope) }, body: enveloped,
        // A streamed request body; Node's fetch refuses one without it, workerd ignores it.
        duplex: 'half',
      } as RequestInit, builtForScope, slug);
      return release(tenantId, sent, undefined);
    },
    async over(tenantId, buildId, builtForScope) {
      const response = await request(tenantId, 'build-over', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ buildId }), signal: AbortSignal.timeout(5000),
      }, builtForScope);
      // A 404 is a builder from before it, which kept no place.
      if (!response.ok && response.status !== 404) throw new ControlPlaneError(502, 'the build service did not take that the build is over');
    },
    accept(tenantId, slug, input, push) {
      return acceptedBy(tenantId, request(tenantId, acceptPath(push), {
        method: 'POST', headers: { 'content-type': 'application/json', [PUSHED_BY_HEADER]: push.actor, ...(push.buildId ? { [BUILD_ID_HEADER]: push.buildId } : {}) }, body: JSON.stringify({ slug, request: input, ...(push.login ? { login: push.login } : {}) }),
      }, push.builtForScope, slug));
    },
    // The snapshot streams through between a line naming the build and the byte that says it came
    // whole, which is written only once `snapshot` ends: one its caller refused midway never reads
    // as whole to the builder, which keeps it as it arrives and accepts nothing before that byte.
    acceptStream(tenantId, slug, scalars, snapshot, push) {
      const framed = snapshot.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ slug, scalars, ...(push.login ? { login: push.login } : {}) })}\n`));
        },
        flush(controller) {
          controller.enqueue(new Uint8Array([SOURCE_STREAM_END]));
        },
      }));
      return acceptedBy(tenantId, request(tenantId, acceptPath(push), {
        method: 'POST', headers: { 'content-type': SOURCE_STREAM_TYPE, [PUSHED_BY_HEADER]: push.actor }, body: framed,
        // A streamed request body; Node's fetch refuses one without it, workerd ignores it.
        duplex: 'half',
      } as RequestInit, push.builtForScope, slug));
    },
    async record(tenantId, buildId, builtForScope) {
      const response = await request(tenantId, `builds/${encodeURIComponent(buildId)}`, undefined, builtForScope);
      if (response.status === 404) return null;
      if (!response.ok) {
        const problem = await response.json().catch(() => null) as { detail?: string } | null;
        throw new ControlPlaneError(response.status >= 500 ? 502 : response.status, problem?.detail ?? 'the build service refused the read');
      }
      const record = sourceBuildRecord.safeParse(await response.json().catch(() => null));
      if (!record.success) throw new ControlPlaneError(502, 'the build service answered a record in a shape this control plane does not know');
      return record.data;
    },
    scopeWorkspace: {
      assertIdle: (tenantId, scopeId) => workspace('GET', tenantId, scopeId),
      remove: (tenantId, scopeId) => workspace('DELETE', tenantId, scopeId),
    },
    // Nothing was ever built through a service this control plane was not given, so it keeps no workspace.
    ...(service && token
      ? {
          tenantWorkspace: {
            contents: async (tenantId: string) => (await tenantWorkspace('GET', tenantId)).json(),
            remove: async (tenantId: string) => {
              await tenantWorkspace('DELETE', tenantId);
            },
          },
        }
      : {}),
    async changes(tenantId, slug) {
      const response = await request(tenantId, `changes?slug=${encodeURIComponent(slug)}`);
      if (!response.ok) {
        const problem = await response.json().catch(() => null) as { detail?: string } | null;
        throw new ControlPlaneError(response.status >= 500 ? 502 : response.status, problem?.detail ?? 'the build service refused the read');
      }
      const changes = hostedChanges.safeParse(await response.json().catch(() => null));
      if (!changes.success) throw new ControlPlaneError(502, 'the build service answered changes in a shape this control plane does not know');
      return changes.data;
    },
    async toolchain() {
      // Platform-wide, so no team's builder answers it; the tenant header is only the transport's.
      const response = await request('platform', 'toolchain');
      // A builder from before #3503 has no such route and answers 404: it cannot say, so neither can we.
      if (response.status === 404) return null;
      if (!response.ok) throw new ControlPlaneError(502, 'the build service refused the read');
      const toolchain = sourceBuilderToolchain.safeParse(await response.json().catch(() => null));
      if (!toolchain.success) throw new ControlPlaneError(502, 'the build service answered its versions in a shape this control plane does not know');
      return toolchain.data;
    },
    async heldFiles() {
      // Platform-wide, like the toolchain: the tenant header is only the transport's.
      const response = await request('platform', 'held-files');
      // Switched off, or a builder from before #4196: it lists none, and a push sends every file.
      if (response.status === 404) return null;
      if (!response.ok) throw new ControlPlaneError(502, 'the build service refused the read');
      const index = heldSourceIndex.safeParse(await response.json().catch(() => null));
      if (!index.success) throw new ControlPlaneError(502, 'the build service answered its held files in a shape this control plane does not know');
      return index.data;
    },
    async repositories(tenantId) {
      const response = await request(tenantId, 'project-repository?list=1', { signal: AbortSignal.timeout(5000) });
      // A builder predating the projection requires a single slug on this route.
      if (response.status === 400) return undefined;
      if (!response.ok) throw new ControlPlaneError(502, 'The builder could not list project repositories.');
      const rows = z.array(z.object({ slug: z.string(), status: projectRepositoryStatus })).safeParse(await response.json().catch(() => null));
      if (!rows.success) throw new ControlPlaneError(502, 'The builder returned invalid project metadata.');
      return rows.data;
    },
    async repository(tenantId, slug, association, asks) {
      // #2953: a read names the slug in the query; an association is a PUT carrying the repository.
      const response = association
        ? await request(tenantId, 'project-repository', {
          method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug, association }),
        })
        : await request(tenantId, `project-repository?slug=${encodeURIComponent(slug)}${asks?.madeInBuilder ? '&made=1' : ''}`);
      // A builder from before #2953 has no such route, and says only that.
      if (response.status === 404) throw new ControlPlaneError(501, 'the build service does not keep project repositories for a connected repository yet');
      if (!response.ok) {
        const problem = await response.json().catch(() => null) as { detail?: string } | null;
        throw new ControlPlaneError(response.status >= 500 ? 502 : response.status, problem?.detail ?? 'the build service refused the repository');
      }
      const result = repositoryAssociationResult.safeParse(await response.json().catch(() => null));
      if (!result.success) throw new ControlPlaneError(502, 'the build service answered a project repository in a shape this control plane does not know');
      return result.data;
    },
    async projects(tenantId, input) {
      return request(tenantId, 'projects', {
        method: input.method,
        ...(input.method === 'GET' ? {} : { headers: { 'content-type': 'application/json' }, body: await input.text() }),
      });
    },
  };
}
