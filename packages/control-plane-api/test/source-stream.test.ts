import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { migrationDigestOf, platformActorId, SOURCE_REQUEST_BYTES_MAX, SOURCE_SNAPSHOT_HEADER, SOURCE_SNAPSHOT_LAST, SOURCE_STREAM_END, SOURCE_STREAM_TYPE, tenantId, type BuiltSource, type SourceBuildService } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { createControlPlaneApi, mintPushToken, pushActorFor, pushTokenBuilderAuth, sourceBuildService, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { SourceBodyScanner } from '../src/source-stream.js';
import { ACCEPTED_SOURCE_REQUEST_BYTES_MAX, BUFFERED_SOURCE_REQUEST_BYTES_MAX } from '../src/source-builds.js';

const encoder = new TextEncoder();
const revision = 'a'.repeat(40);
const file = '{"path":"package.json","base64":"e30=","executable":false}';

/** A body that yields one chunk per pull and counts them, so a test sees how far the route read it. */
function chunked(parts: string[]) {
  const state = { pulls: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const part = parts[state.pulls++];
      if (part === undefined) controller.close();
      else controller.enqueue(encoder.encode(part));
    },
  }, { highWaterMark: 0 });
  return { stream, state };
}

async function release(version: string): Promise<BuiltSource> {
  const form = new FormData();
  form.set('manifest', JSON.stringify({
    version, entry: 'worker.js', compatibilityDate: '2026-06-01', doClasses: [], bindings: [], migrations: [],
    registry: { permissions: [], roles: [], entityGrants: [] },
    digests: { manifest: 'manifest', permission: 'permission', migration: await migrationDigestOf({ doClasses: [], migrations: [] }) },
    build: { id: 'build-1', projectId: 'project-1', revision, toolchain: 'pinned-toolchain' },
  }));
  form.set('worker.js', new Blob(['export default {fetch(){return new Response("built")}}'], { type: 'application/javascript+module' }), 'worker.js');
  return { form, projectId: 'project-1', revision, dataLoss: { status: 'passed', authored: 0 } };
}

describe('a push sent with its snapshot last', () => {
  let root: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const secret = 'source-stream-test';
  const build = vi.fn<SourceBuildService['build']>();
  const buildStream = vi.fn<NonNullable<SourceBuildService['buildStream']>>();
  const deploy = vi.fn(async () => {});
  /** What the fake builder read whole, and how far the client's body had been read when it was called. */
  let forwarded: string[];
  /** What the fake builder had received of a body whose stream then failed. */
  let partial: string[];
  let pulledAtCall: number[];
  let current: { pulls: number };
  let headers: Record<string, string>;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'source-stream-'));
    host = new SqliteScopeHost({ dir: root });
    await host.admin.createTenant(staff, { id: tenant, slug: 'acme', name: 'Acme' });
    build.mockReset(); buildStream.mockReset(); deploy.mockClear();
    forwarded = []; partial = []; pulledAtCall = [];
    build.mockImplementation(async (_tenant, _slug, input) => release(input.version));
    // Reads the body as the builder does, whole, before anything else. A stream that errors fails the
    // read with the transport's own error, as a service binding does, never with the refusal itself.
    buildStream.mockImplementation(async (_tenant, _slug, scalars, body) => {
      pulledAtCall.push(current.pulls);
      const reader = body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      try {
        for (let r = await reader.read(); !r.done; r = await reader.read()) text += decoder.decode(r.value, { stream: true });
      } catch {
        partial.push(text);
        throw new Error('the request body was not received');
      }
      forwarded.push(text);
      return release(scalars.version);
    });
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: { build, buildStream, projects: vi.fn(), record: vi.fn(), changes: vi.fn() }, deployVertical: deploy,
      sourceRequestBytesMax: 1024,
    });
    const token = await mintPushToken(secret, { actor: await pushActorFor(tenant), tenantId: tenant, tenantSlug: 'acme' });
    headers = { 'x-service-token': token, 'content-type': 'application/json', [SOURCE_SNAPSHOT_HEADER]: SOURCE_SNAPSHOT_LAST };
  });
  afterEach(async () => { await host.close(); rmSync(root, { recursive: true, force: true }); });

  const push = (parts: string[], sent = headers) => {
    const { stream, state } = chunked(parts);
    current = state;
    return app.request(new Request('http://cp/verticals/demo/deploy', { method: 'POST', headers: sent, body: stream, duplex: 'half' } as RequestInit));
  };

  it('is judged by the scalars before its snapshot, and the body goes to the builder unread past them', async () => {
    const parts = ['{"version":"1.0.0","tenant":"acme","snapshot":', '{"files":[', file, ']}', '}'];
    const response = await push(parts);
    expect(response.status, await response.clone().text()).toBe(201);
    expect(build).not.toHaveBeenCalled();
    expect(buildStream).toHaveBeenCalledWith(tenant, 'acme/demo', expect.objectContaining({ version: '1.0.0', tenant: 'acme' }), expect.any(ReadableStream), undefined);
    // Called once the first chunk, which holds the snapshot's key, was read: the snapshot was not.
    expect(pulledAtCall).toEqual([1]);
    expect(forwarded).toEqual([parts.join('')]);
    expect(deploy).toHaveBeenCalledOnce();
  });

  // Each case names its offence: bytes that must never reach the builder, not even in part.
  it.each([
    ['anything but its closing brace after the snapshot', ['{"version":"1.0.0","snapshot":', `{"files":[${file}]}`, ' x}'], 400, /other than its closing brace after its snapshot/, ' x'],
    ['a key after the snapshot', ['{"version":"1.0.0","snapshot":', `{"files":[${file}]}`, ',"version":"9.9.9"}'], 400, /key after its snapshot/, '9.9.9'],
    ['a second snapshot', ['{"version":"1.0.0","snapshot":', `{"files":[${file}]}`, ',"snapshot":{"files":[]}}'], 400, /key after its snapshot/, '"files":[]'],
    ['something after the request', ['{"version":"1.0.0","snapshot":', `{"files":[${file}]}`, '},{"version":"9.9.9"}'], 400, /after its closing brace/, '9.9.9'],
    ['a top-level key twice', ['{"version":"1.0.0","version":"9.9.9","snapshot":', `{"files":[${file}]}}`], 400, /names 'version' twice/, '9.9.9'],
    ['a top-level key twice, escaped', ['{"version":"1.0.0","vers\\u0069on":"9.9.9","snapshot":', `{"files":[${file}]}}`], 400, /names 'version' twice/, '9.9.9'],
    ['a body over the cap', ['{"version":"1.0.0","snapshot":', `{"files":[${file}`, `,${file}`.repeat(30), ']}}'], 413, /over 1024 bytes/, `},${file}`],
    ['a snapshot nested past the limit', ['{"version":"1.0.0","snapshot":', `{"files":${'['.repeat(40)}`, `${']'.repeat(40)}}}`], 400, /nests deeper than 32 levels/, ']'],
    ['a body ended early', ['{"version":"1.0.0","snapshot":', `{"files":[${file}]}`], 400, /ended before its closing brace/, null],
  ])('is refused for %s while it streams, before the builder has it whole', async (_case, parts, status, detail, offence) => {
    const response = await push(parts);
    expect(response.status).toBe(status);
    expect((await response.json()).detail).toMatch(detail);
    // The builder never read a whole body, so it never parsed one, and nothing was published.
    expect(forwarded).toEqual([]);
    if (offence) expect(partial.join('')).not.toContain(offence);
    expect(deploy).not.toHaveBeenCalled();
  });

  it('is refused at its declared length when that is over the cap, before any of it is read', async () => {
    const response = await push(['{"version":"1.0.0","snapshot":{}}'], { ...headers, 'content-length': '1025' });
    expect(response.status).toBe(413);
    expect(current.pulls).toBe(0);
    expect(buildStream).not.toHaveBeenCalled();
  });

  it('asking for an answer at once, is read whole and accepted up to the request bound as sent, its paths included, and streams past it', async () => {
    expect(ACCEPTED_SOURCE_REQUEST_BYTES_MAX).toBe(17 * 1024 * 1024);
    const accept = vi.fn<NonNullable<SourceBuildService['accept']>>(async () => ({ buildId: 'b1' }));
    // Its snapshot is 4 bytes of base64, at the accepted bound; only its paths decide how long it is as sent.
    const body = (dir: string) => `{"version":"1.0.0","snapshot":{"files":[{"path":"${dir}/package.json","base64":"e30=","executable":false}],"directory":"${dir}"}}`;
    const atBound = body('p'.repeat(40));
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
      sourceBuilds: { build, buildStream, accept, projects: vi.fn(), record: vi.fn(), changes: vi.fn() }, deployVertical: deploy,
      sourceRequestBytesMax: 1024, acceptedSourceBytesMax: 4, acceptedSourceRequestBytesMax: atBound.length,
    });
    const asked = (sent: string) => ({ ...headers, prefer: 'respond-async', 'content-length': String(sent.length) });

    const accepted = await push([atBound], asked(atBound));
    expect(accepted.status, await accepted.clone().text()).toBe(202);
    expect(accept).toHaveBeenCalledWith(tenant, 'acme/demo', expect.objectContaining({ version: '1.0.0', snapshot: expect.objectContaining({ files: [expect.objectContaining({ base64: 'e30=' })] }) }), { actor: expect.any(String) });
    expect(buildStream).not.toHaveBeenCalled();

    // A longer path, and it is past the bound: still streamed, its snapshot unread here, and built while its caller waits.
    const over = body('p'.repeat(41));
    const streamed = await push([over], asked(over));
    expect(streamed.status, await streamed.clone().text()).toBe(201);
    expect(streamed.headers.get('preference-applied')).toBeNull();
    expect(forwarded).toEqual([over]);
    expect(accept).toHaveBeenCalledOnce();
    expect(build).not.toHaveBeenCalled();
  });

  it('is read to its end when the build service fails before taking it, so its client reads the answer', async () => {
    buildStream.mockRejectedValueOnce(new ControlPlaneError(503, 'platform source builds are not configured'));
    const parts = ['{"version":"1.0.0","snapshot":', '{"files":[', file, ']}', '}'];
    const response = await push(parts);
    expect(response.status).toBe(503);
    expect(current.pulls).toBe(parts.length + 1);
  });

  it('is capped at the snapshot cap and room for its paths by default', () => {
    expect(new SourceBodyScanner().limit).toBe(SOURCE_REQUEST_BYTES_MAX);
    expect(SOURCE_REQUEST_BYTES_MAX).toBe(56 * 1024 * 1024);
  });

  it('is read whole, as before, when its client does not say it sends the snapshot last', async () => {
    const { [SOURCE_SNAPSHOT_HEADER]: _, ...buffered } = headers;
    const body = `{"snapshot":{"files":[${file}]},"version":"1.0.0"}`;
    const response = await push([body], buffered);
    expect(response.status, await response.clone().text()).toBe(201);
    expect(buildStream).not.toHaveBeenCalled();
    expect(build).toHaveBeenCalledWith(tenant, 'acme/demo', expect.objectContaining({ version: '1.0.0', snapshot: undefined }), body, undefined);
  });

  describe('read whole, its client not sending the snapshot last', () => {
    const body = `{"snapshot":{"files":[${file}]},"version":"1.0.0"}`;
    const bounded = (limit: number) => {
      app = createControlPlaneApi({
        host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
        sourceBuilds: { build, buildStream, projects: vi.fn(), record: vi.fn(), changes: vi.fn() }, deployVertical: deploy,
        sourceRequestBytesMax: 1024, bufferedSourceRequestBytesMax: limit,
      });
      const { [SOURCE_SNAPSHOT_HEADER]: _, ...buffered } = headers;
      return buffered;
    };
    const refusedForItsSize = async (response: Response, limit: number) => {
      expect(response.status).toBe(413);
      expect(response.headers.get('content-type')).toMatch(/^application\/problem\+json/);
      expect((await response.json()).detail).toBe(`the source request is over ${limit} bytes, the most the platform reads whole; upgrade @substrat-run/cli to 0.85.2 or later, which sends the snapshot last so the platform streams it to the builder instead of holding it`);
      expect(build).not.toHaveBeenCalled();
      expect(deploy).not.toHaveBeenCalled();
    };

    it('is built at its bound, by its declared length or counted', async () => {
      const buffered = bounded(body.length);
      const declared = await push([body], { ...buffered, 'content-length': String(body.length) });
      expect(declared.status, await declared.clone().text()).toBe(201);
      // Another version, the same length: the first is published already.
      const again = body.replace('1.0.0', '1.0.1');
      const counted = await push([again.slice(0, 20), again.slice(20)], buffered);
      expect(counted.status, await counted.clone().text()).toBe(201);
      expect(build).toHaveBeenCalledTimes(2);
    });

    it('is refused one byte over its bound by its declared length, before any of it is read', async () => {
      const buffered = bounded(body.length - 1);
      const response = await push([body], { ...buffered, 'content-length': String(body.length) });
      await refusedForItsSize(response, body.length - 1);
      expect(current.pulls).toBe(0);
    });

    it('is refused once a chunked body passes its bound, unread past the chunk that crossed it', async () => {
      const buffered = bounded(body.length - 1);
      const response = await push([body.slice(0, 20), body.slice(20), body], buffered);
      await refusedForItsSize(response, body.length - 1);
      expect(current.pulls).toBe(2);
    });

    it('sent last to a control plane that cannot stream it, is refused over its bound without being told to upgrade', async () => {
      app = createControlPlaneApi({
        host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
        sourceBuilds: { build, projects: vi.fn(), record: vi.fn(), changes: vi.fn() }, deployVertical: deploy,
        bufferedSourceRequestBytesMax: body.length - 1,
      });
      const response = await push([body.slice(0, 20), body.slice(20)]);
      expect(response.status).toBe(413);
      expect((await response.json()).detail).toBe(`the source request is over ${body.length - 1} bytes, the most this control plane reads whole, and it cannot stream a build's snapshot; push a smaller source, or push to a control plane whose build service streams`);
      expect(build).not.toHaveBeenCalled();
    });

    it('is bounded at 24 MiB by default', () => {
      expect(BUFFERED_SOURCE_REQUEST_BYTES_MAX).toBe(24 * 1024 * 1024);
    });
  });

  describe('whose client asks for an answer at once, to a build service that keeps a snapshot as it arrives', () => {
    const asked = () => ({ ...headers, prefer: 'respond-async' });
    const accept = vi.fn<NonNullable<SourceBuildService['accept']>>();
    let acceptStream: ReturnType<typeof vi.fn<NonNullable<SourceBuildService['acceptStream']>>>;

    beforeEach(() => {
      accept.mockReset();
      // Reads the snapshot as the builder does, and accepts only once it came whole.
      acceptStream = vi.fn(async (_tenant, _slug, _scalars, snapshot) => {
        pulledAtCall.push(current.pulls);
        let text = '';
        try {
          for await (const chunk of snapshot) text += new TextDecoder().decode(chunk);
        } catch {
          partial.push(text);
          throw new ControlPlaneError(400, 'the submitted source ended before it was whole');
        }
        forwarded.push(text);
        return { buildId: 'b1' };
      });
      app = createControlPlaneApi({
        host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret),
        sourceBuilds: { build, buildStream, accept, acceptStream, projects: vi.fn(), record: vi.fn(), changes: vi.fn() }, deployVertical: deploy,
        // Under every size below, so what is accepted is accepted as it streams, not by its size.
        sourceRequestBytesMax: 1024, acceptedSourceBytesMax: 1, acceptedSourceRequestBytesMax: 1,
      });
    });

    const snapshot = `{"files":[${file}], "directory":"." }`;
    // Chunk boundaries inside the key, at the snapshot's first and last byte, and between the two braces.
    it.each([
      ['in one chunk', [`{"version":"1.0.0","snapshot": ${snapshot} }`]],
      ['a byte at a time', [...`{"version":"1.0.0","snapshot":${snapshot}}`]],
      ['cut at its edges', ['{"version":"1.0.0","snapshot":', snapshot, '}']],
    ])('is accepted whatever its size, sent on as the snapshot alone, %s', async (_case, parts) => {
      const response = await push(parts, asked());
      expect(response.status, await response.clone().text()).toBe(202);
      expect(await response.json()).toMatchObject({ buildId: 'b1' });
      expect(response.headers.get('preference-applied')).toBe('respond-async');
      expect(acceptStream).toHaveBeenCalledWith(tenant, 'acme/demo', expect.objectContaining({ version: '1.0.0' }), expect.any(ReadableStream), { actor: expect.any(String) });
      expect(forwarded.map((text) => text.trim())).toEqual([snapshot]);
      // Nothing held or built it here, and nothing is published before the build hands over.
      for (const other of [accept, build, buildStream, deploy]) expect(other).not.toHaveBeenCalled();
    });

    it('is refused with what was wrong when it is out of shape past its snapshot, and nothing is accepted', async () => {
      const response = await push(['{"version":"1.0.0","snapshot":', snapshot, ',"version":"9.9.9"}'], asked());
      expect(response.status).toBe(400);
      expect((await response.json()).detail).toMatch(/key after its snapshot/);
      expect(forwarded).toEqual([]);
      expect(partial).toEqual([snapshot]);
    });

    it('is built while it waits when it did not ask', async () => {
      expect((await push([`{"version":"1.0.0","snapshot":${snapshot}}`])).status).toBe(201);
      expect(acceptStream).not.toHaveBeenCalled();
      expect(buildStream).toHaveBeenCalledOnce();
    });
  });

  it('is sent to be accepted between the line naming its build and the byte that says it came whole', async () => {
    const received: Array<{ type: string | null; body: string }> = [];
    const service = sourceBuildService({
      async fetch(request) {
        received.push({ type: request.headers.get('content-type'), body: await request.text() });
        return Response.json({ buildId: 'b1' }, { status: 202 });
      },
    }, 'service-token');
    const scalars = { version: '1.0.0', allowFork: false, allowUnservedUi: false, allowUnsweptSchedules: false, requireDataLossCheck: false };
    await expect(service.acceptStream!(tenant, 'acme/demo', scalars, chunked(['{"files"', ':[]}']).stream, { actor: 'actor-1' })).resolves.toEqual({ buildId: 'b1' });
    expect(received).toEqual([{
      type: SOURCE_STREAM_TYPE,
      body: `${JSON.stringify({ slug: 'acme/demo', scalars })}\n{"files":[]}${String.fromCharCode(SOURCE_STREAM_END)}`,
    }]);

    const refused = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"files":[]}'));
        controller.error(new Error('refused'));
      },
    });
    await expect(service.acceptStream!(tenant, 'acme/demo', scalars, refused, { actor: 'actor-1' })).rejects.toThrow();
    expect(received).toHaveLength(1);
  });

  it('is sent to the builder whole, beside the scalars judged, and never whole once its stream is refused', async () => {
    const received: unknown[] = [];
    const failed: unknown[] = [];
    const service = sourceBuildService({
      async fetch(request) {
        try {
          received.push(JSON.parse(await request.text()));
        } catch (e) {
          failed.push(e);
          throw e;
        }
        const form = new FormData();
        form.set('buildResult', JSON.stringify({ projectId: 'project-1', revision, dataLoss: { status: 'skipped', why: 'test' } }));
        return new Response(form);
      },
    }, 'service-token');
    const scalars = { version: '1.0.0', allowFork: false, allowUnservedUi: false, allowUnsweptSchedules: false, requireDataLossCheck: false };
    const body = `{"version":"1.0.0","snapshot":{"files":[${file}]}}`;
    await expect(service.buildStream!(tenant, 'acme/demo', scalars, chunked([body.slice(0, 20), body.slice(20)]).stream)).resolves.toMatchObject({ revision });
    expect(received).toEqual([{ slug: 'acme/demo', scalars, request: JSON.parse(body) }]);

    const refused = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(body));
        controller.error(new Error('refused'));
      },
    });
    await expect(service.buildStream!(tenant, 'acme/demo', scalars, refused)).rejects.toThrow();
    expect(received).toHaveLength(1);
    expect(failed).toHaveLength(1);
  });
});
