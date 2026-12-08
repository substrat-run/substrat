import { hostedChanges, repositoryAssociationResult, sourceBuildAccepted, sourceBuilderToolchain, sourceBuildRecord, sourceBuildResult, type BuiltSource, type SourceBuildAccepted, type SourceBuildRequest, type SourceBuildService } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';

/**
 * The largest submitted snapshot a build is accepted for, counted as `SOURCE_BYTES_MAX` counts it
 * (its files' base64). The builder keeps an accepted build's snapshot in its agent's storage before
 * it answers, inside one storage transaction, and a 32.6 MB snapshot reset the agent before it
 * answered, twice, while the same tree built while its caller waited. Until the snapshot is kept
 * outside that transaction, a larger one is not accepted: the deploy route builds it while its
 * caller waits (a `Prefer: respond-async` is the server's to ignore), and the staff route, which
 * has no waiting caller, refuses it. A quarter of the size that failed, and several times a
 * project `npm create substrat` hands out.
 */
export const ACCEPTED_SOURCE_BYTES_MAX = 8 * 1024 * 1024;

/**
 * With `SOURCE_BUILD_STREAM` on, the most of a request's body, as sent, read before a build is
 * accepted: twice the accepted snapshot and a MiB for its paths and the other members. The body is
 * passed to the builder as it is read, so a build is accepted only if its whole body arrived within
 * this, and a larger one builds while its caller waits, as a snapshot over the bound does. Counted
 * as sent, not decoded, and paths included: JSON written with `\u` escapes can take six times its
 * characters, and the schema admits 20,000 paths of up to 1,024 characters, so a body, a `substrat
 * push` among them, can build while its caller waits even when its decoded snapshot is within the bound.
 */
export function acceptedSourceWireBytes(acceptedSourceBytesMax: number): number {
  return 2 * acceptedSourceBytesMax + 1024 * 1024;
}

/** What `ACCEPTED_SOURCE_BYTES_MAX` is judged against: a submitted snapshot's base64, 0 for a pinned revision. */
export function submittedSourceBytes(request: SourceBuildRequest): number {
  return request.snapshot?.files.reduce((bytes, file) => bytes + file.base64.length, 0) ?? 0;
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
 * A source build handed the builder's body as a stream (`SOURCE_BUILD_STREAM`, `readSourceBody`'s
 * `forward`, which carries the slug), so the control plane never holds the snapshot as a value. The builder validates the
 * snapshot, as it validates every request it is sent. `revision` is the pinned one a release must
 * have been built from, when the request pinned one.
 */
export interface SourceBuildForwarding {
  buildFrom(tenantId: string, body: ReadableStream<Uint8Array>, revision: string | undefined): Promise<BuiltSource>;
  acceptFrom(tenantId: string, body: ReadableStream<Uint8Array>): Promise<SourceBuildAccepted>;
}

/** Private service transport. An absent binding fails closed; it never accepts local bundles. */
export function sourceBuildService(service: { fetch(request: Request): Promise<Response> } | undefined, token: string | undefined): SourceBuildService & SourceBuildForwarding {
  const request = async (tenantId: string, path: string, init?: RequestInit): Promise<Response> => {
    if (!service || !token) throw new ControlPlaneError(503, 'platform source builds are not configured');
    return service.fetch(new Request(`https://builder/internal/${path}`, {
      ...init,
      headers: { ...Object.fromEntries(new Headers(init?.headers)), 'x-service-token': token, 'x-substrat-tenant': tenantId },
    }));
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
  const accepted = async (tenantId: string, sent: Promise<Response>): Promise<SourceBuildAccepted> => {
    const response = await reached(tenantId, sent);
    if (response.status !== 202) {
      await failed(response, response.status >= 500 || response.ok ? 502 : response.status, 'the build service did not accept the build');
    }
    const answer = sourceBuildAccepted.safeParse(await response.json().catch(() => null));
    if (!answer.success) throw new ControlPlaneError(502, 'the build service answered an accepted build in a shape this control plane does not know');
    return answer.data;
  };
  /** The request a forwarded body goes in: streamed, so a chunk is released once the builder has read it. */
  const forwarded = (body: ReadableStream<Uint8Array>): RequestInit => ({
    method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half',
  } as RequestInit);
  return {
    // Not async: an async frame keeps its locals alive across every await, so `input` and its
    // serialisation would be held for the whole build. Here the request, snapshot and all, is
    // serialised once into the outgoing body, and only the response and the revision wait.
    build(tenantId, slug, input): Promise<BuiltSource> {
      const sent = request(tenantId, 'build', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug, request: input }),
      });
      return release(tenantId, sent, input.revision);
    },
    buildFrom(tenantId, body, revision): Promise<BuiltSource> {
      return release(tenantId, request(tenantId, 'build', forwarded(body)), revision);
    },
    accept(tenantId, slug, input) {
      return accepted(tenantId, request(tenantId, 'builds', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug, request: input }),
      }));
    },
    acceptFrom(tenantId, body) {
      return accepted(tenantId, request(tenantId, 'builds', forwarded(body)));
    },
    async record(tenantId, buildId) {
      const response = await request(tenantId, `builds/${encodeURIComponent(buildId)}`);
      if (response.status === 404) return null;
      if (!response.ok) {
        const problem = await response.json().catch(() => null) as { detail?: string } | null;
        throw new ControlPlaneError(response.status >= 500 ? 502 : response.status, problem?.detail ?? 'the build service refused the read');
      }
      const record = sourceBuildRecord.safeParse(await response.json().catch(() => null));
      if (!record.success) throw new ControlPlaneError(502, 'the build service answered a record in a shape this control plane does not know');
      return record.data;
    },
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
    async repository(tenantId, slug, association) {
      // #2953: a read names the slug in the query; an association is a PUT carrying the repository.
      const response = association
        ? await request(tenantId, 'project-repository', {
          method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug, association }),
        })
        : await request(tenantId, `project-repository?slug=${encodeURIComponent(slug)}`);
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
