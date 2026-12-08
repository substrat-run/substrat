import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { migrationDigestOf, platformActorId, SOURCE_BYTES_MAX, tenantId, z } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintPushToken, pushActorFor, pushTokenBuilderAuth, sourceBuildService, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { readSourceBody } from '../src/source-build-stream.js';

const encoder = new TextEncoder();
/** `bytes` as a stream of `size`-byte chunks, so a token can fall across any boundary. */
const chunked = (bytes: Uint8Array, size: number) => new ReadableStream<Uint8Array>({
  start(controller) {
    for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
    controller.close();
  },
});
/** Read whole, as a body under the read-ahead is. */
const read = (text: string, size = 7) => readSourceBody(chunked(encoder.encode(text), size), Infinity);
const drain = async (stream: ReadableStream<Uint8Array>) => new TextDecoder().decode(await new Response(stream).arrayBuffer());

describe('a source deploy body read without parsing its snapshot (SOURCE_BUILD_STREAM)', () => {
  // Escapes in a key, in a path and in the base64 count as one character, as `submittedSourceBytes` counts them.
  const text = ' {"version":"1.0.0", "snap\\u0073hot" : {"files":[{"path":"a\\"b.json","base64":"e30="},{"base64":"QU\\/B","path":"x"}],"directory":"."},'
    + '"origin":{"source":"git","gitRepo":"o/r"},"tenant":"acme","allowFork":true} ';
  const head = {
    version: '1.0.0', origin: { source: 'git', gitRepo: 'o/r' }, tenant: 'acme',
    allowFork: true, allowUnservedUi: false, allowUnsweptSchedules: false, requireDataLossCheck: false,
  };

  it('judges every member but the snapshot, counts its base64 across any chunking, and forwards the bytes as sent', async () => {
    for (const size of [1, 2, 3, 5, 64]) {
      const body = await read(text, size);
      expect([body.head, body.submittedBytes]).toEqual([head, 8]);
      const { body: forwarded, judged } = body.forward('acme/demo');
      expect(await drain(forwarded)).toBe(`{"slug":"acme/demo","request":${text}}`);
      expect(await judged).toEqual(head);
      expect(() => body.forward('acme/demo')).toThrow(/forwarded once/);
    }
    const pinned = await read(`{"version":"1.0.0","revision":"${'a'.repeat(40)}"}`);
    expect([pinned.submittedBytes, pinned.head?.revision]).toEqual([0, 'a'.repeat(40)]);
  });

  it('passes a body past its read-ahead on as it is read, and judges the members after its snapshot as it ends', async () => {
    for (const size of [1, 4, 64]) {
      const body = await readSourceBody(chunked(encoder.encode(text), size), 0);
      expect(body.head).toBeUndefined();
      expect(body.seen).toEqual({ version: '1.0.0' });
      const admitted: unknown[] = [];
      const { body: forwarded, judged } = body.forward('acme/demo', (h) => admitted.push(h));
      expect(await drain(forwarded)).toBe(`{"slug":"acme/demo","request":${text}}`);
      expect([await judged, admitted, body.submittedBytes]).toEqual([head, [head], 8]);
    }
  });

  it.each([
    ['a member the request does not declare', '"extra":1'],
    ['a member of the wrong type', '"allowFork":"yes"'],
    ['a member the admission refuses', '"tenant":"other"'],
  ])('cuts a forwarded body short at %s after its snapshot, so the builder cannot parse it', async (_why, late) => {
    const sent = `{"version":"1.0.0","snapshot":{"files":[{"path":"package.json","base64":"e30="}]},${late}}`;
    const body = await readSourceBody(chunked(encoder.encode(sent), 3), 0);
    const { body: forwarded, judged } = body.forward('acme/demo', (h) => { if (h.tenant === 'other') throw new Error('refused'); });
    const reader = forwarded.getReader();
    let got = '';
    await expect((async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; got += new TextDecoder().decode(value); } })()).rejects.toBeDefined();
    await expect(judged).rejects.toBeDefined();
    expect(() => JSON.parse(got)).toThrow();
  });

  it.each([
    ['malformed JSON', '{"version":"1.0.0",', 400],
    ['a member sent twice', '{"version":"1.0.0","snapshot":{},"snapshot":{}}', 400],
    ['a top level that is not an object', '["version"]', 400],
    ['content after the request', '{"version":"1.0.0","snapshot":{}} {}', 400],
    ['a missing colon', '{"version" "1.0.0"}', 400],
  ])('refuses %s before anything is built', async (_why, text, status) => {
    await expect(read(text)).rejects.toMatchObject({ status });
  });

  it.each([
    ['a member the request does not declare', '{"version":"1.0.0","snapshot":{},"extra":1}'],
    ['both a snapshot and a revision', `{"version":"1.0.0","snapshot":{},"revision":"${'a'.repeat(40)}"}`],
    ['neither a snapshot nor a revision', '{"version":"1.0.0"}'],
    ['a member of the wrong type', '{"version":1,"snapshot":{}}'],
  ])('refuses %s as the buffered parse does', async (_why, text) => {
    await expect(read(text)).rejects.toBeInstanceOf(z.ZodError);
  });

  it('reads the deepest request the schema allows, and refuses deeper nesting before it is held', async () => {
    const checked = await read(`{"version":"1.0.0","snapshot":{"files":[{"path":"package.json","base64":"e30="}]},"origin":{"source":"cli","checks":{"status":"passed","ran":["test"]}}}`);
    expect(checked.head?.origin).toEqual({ source: 'cli', checks: { status: 'passed', ran: ['test'] } });
    // Four MiB of brackets where a file should be: under the body cap, one stack entry each if allowed.
    const deep = `{"version":"1.0.0","snapshot":{"files":[${'['.repeat(4 * 1024 * 1024)}`;
    await expect(read(deep, 64 * 1024)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/nests deeper/) });
  });

  it('refuses more than a MiB outside the snapshot, which is held before the snapshot starts', async () => {
    const padded = `{"version":"1.0.0",${' '.repeat(2 * 1024 * 1024)}"snapshot":{"files":[{"path":"package.json","base64":"e30="}]}}`;
    await expect(read(padded, 64 * 1024)).rejects.toMatchObject({ status: 413 });
  });

  it('refuses a snapshot over the upload limit while it is read', async () => {
    const over = 'A'.repeat(SOURCE_BYTES_MAX + 4);
    await expect(read(`{"version":"1.0.0","snapshot":{"files":[{"path":"a","base64":"${over}"}]}}`, 1024 * 1024)).rejects.toMatchObject({ status: 413 });
  });
});

describe('the deploy route with SOURCE_BUILD_STREAM on', () => {
  let root: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const secret = 'source-build-stream-test';
  const revision = 'b'.repeat(40);
  let headers: Record<string, string>;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'source-stream-'));
    host = new SqliteScopeHost({ dir: root });
    await host.admin.createTenant(staff, { id: tenant, slug: 'acme', name: 'Acme' });
    const token = await mintPushToken(secret, { actor: await pushActorFor(tenant), tenantId: tenant, tenantSlug: 'acme' });
    headers = { 'x-service-token': token, 'content-type': 'application/json' };
  });
  afterEach(async () => { await host.close(); rmSync(root, { recursive: true, force: true }); });

  const release = async (version: string) => {
    const form = new FormData();
    form.set('buildResult', JSON.stringify({ projectId: 'project-1', revision, dataLoss: { status: 'skipped', why: 'test' } }));
    form.set('manifest', JSON.stringify({
      version, entry: 'worker.js', compatibilityDate: '2026-06-01', doClasses: [], bindings: [], migrations: [],
      registry: { permissions: [], roles: [], entityGrants: [] },
      digests: { manifest: 'manifest', permission: 'permission', migration: await migrationDigestOf({ doClasses: [], migrations: [] }) },
      build: { id: 'build-1', projectId: 'project-1', revision, toolchain: 'pinned-toolchain' },
    }));
    form.set('worker.js', new Blob(['export default {fetch(){return new Response("built")}}'], { type: 'application/javascript+module' }), 'worker.js');
    return new Response(form);
  };
  type Sent = { path: string; tenant: string | null; body: Uint8Array | 'cut short' };
  const appWith = (sent: Sent[], acceptedSourceBytesMax?: number) => createControlPlaneApi({
    host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret), deployVertical: async () => {},
    sourceBuildStream: true, ...(acceptedSourceBytesMax === undefined ? {} : { acceptedSourceBytesMax }),
    sourceBuilds: sourceBuildService({
      async fetch(request) {
        const path = new URL(request.url).pathname;
        const tenantHeader = request.headers.get('x-substrat-tenant');
        let body: Uint8Array;
        try {
          body = new Uint8Array(await request.arrayBuffer());
        } catch (e) {
          sent.push({ path, tenant: tenantHeader, body: 'cut short' });
          throw e;
        }
        sent.push({ path, tenant: tenantHeader, body });
        if (path.endsWith('/builds')) return Response.json({ buildId: 'b1' }, { status: 202 });
        return release(JSON.parse(new TextDecoder().decode(body)).request.version);
      },
    }, 'token'),
  });

  // Over the 36 MB snapshot that put the buffered route past its isolate's memory. A node test, so
  // what it proves is the bytes: the builder is handed the client's body unchanged, never a re-serialisation.
  it('hands the builder a 40 MB snapshot byte for byte and publishes its release', async () => {
    const file = 'QUJD'.repeat(256 * 1024); // 1 MiB of base64
    const files = Array.from({ length: 40 }, (_, i) => `{"path":"src/f${i}.ts","base64":"${file}"}`).join(',');
    const sentBody = encoder.encode(`{"version":"1.0.0","snapshot":{"files":[${files}],"directory":"."},"tenant":"acme","allowFork":false}`);
    expect(sentBody.length).toBeGreaterThan(40 * 1024 * 1024);
    const sent: Sent[] = [];
    const response = await appWith(sent).request('/verticals/demo/deploy', {
      method: 'POST', headers, body: chunked(sentBody, 64 * 1024), duplex: 'half',
    } as RequestInit);
    expect(response.status, await response.clone().text()).toBe(201);
    expect(await response.json()).toMatchObject({ verticalSlug: 'acme/demo', revision, projectId: 'project-1' });
    expect(sent.map(({ path, tenant: t }) => [path, t])).toEqual([['/internal/build', tenant]]);
    const prefix = encoder.encode('{"slug":"acme/demo","request":');
    const received = sent[0]!.body as Uint8Array;
    expect(received.length).toBe(prefix.length + sentBody.length + 1);
    expect(Buffer.from(received.subarray(prefix.length, prefix.length + sentBody.length)).equals(Buffer.from(sentBody))).toBe(true);
  });

  it('refuses a pin named after the snapshot as the body ends, and the builder never reads it whole', async () => {
    const sent: Sent[] = [];
    const file = 'QUJD'.repeat(64 * 1024);
    const files = Array.from({ length: 8 }, (_, i) => `{"path":"src/f${i}.ts","base64":"${file}"}`).join(',');
    const sentBody = encoder.encode(`{"version":"1.0.0","snapshot":{"files":[${files}]},"tenant":"other"}`);
    // A client that does not ask to be answered at once has no read-ahead: the body is passed on as it is read.
    const response = await appWith(sent).request('/verticals/demo/deploy', {
      method: 'POST', headers, body: chunked(sentBody, 64 * 1024), duplex: 'half',
    } as RequestInit);
    expect(response.status, await response.clone().text()).toBe(403);
    expect(await response.json()).toMatchObject({ detail: expect.stringMatching(/pinned to workspace 'other'/) });
    expect(sent).toEqual([{ path: '/internal/build', tenant, body: 'cut short' }]);
  });

  it('answers a builder that stops reading part way as the interruption it is, not as a refused body', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateBuilder: pushTokenBuilderAuth(secret), deployVertical: async () => {},
      sourceBuildStream: true,
      sourceBuilds: sourceBuildService({
        async fetch(request) {
          const reader = request.body!.getReader();
          await reader.read();
          await reader.cancel();
          throw new Error('isolate reset');
        },
      }, 'token'),
    });
    const file = 'QUJD'.repeat(64 * 1024);
    const files = Array.from({ length: 8 }, (_, i) => `{"path":"src/f${i}.ts","base64":"${file}"}`).join(',');
    const response = await app.request('/verticals/demo/deploy', {
      method: 'POST', headers, body: chunked(encoder.encode(`{"version":"1.0.0","snapshot":{"files":[${files}]}}`), 64 * 1024), duplex: 'half',
    } as RequestInit);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ detail: 'the build service connection failed before it answered' });
    log.mockRestore();
  });

  it('accepts a body only if it is whole within the wire bound, so an escaped snapshot within the decoded bound builds while its caller waits, staff read to the end included', async () => {
    const sent: Sent[] = [];
    // A 1 MiB bound accepts up to 3 MiB as sent (`acceptedSourceWireBytes`).
    const app = appWith(sent, 1024 * 1024);
    const base64 = 'QUJD'.repeat(256 * 1024);
    const escaped = [...base64].map((ch) => `\\u00${ch.charCodeAt(0).toString(16)}`).join('');
    const push = (written: string) => app.request('/verticals/demo/deploy', {
      method: 'POST', headers: { ...headers, prefer: 'respond-async' },
      body: `{"version":"1.0.0","snapshot":{"files":[{"path":"package.json","base64":"${written}"}]}}`,
    });
    const plain = await push(base64);
    expect(plain.status, await plain.clone().text()).toBe(202);
    const inflated = await push(escaped);
    expect(inflated.status, await inflated.clone().text()).toBe(201);
    expect(inflated.headers.get('preference-applied')).toBeNull();
    // Staff naming the workspace after the snapshot are read to the end (`finish`), so the body is
    // whole: the bound still holds. Chunked, so the pin is not already read when the read-ahead stops.
    const staffInflated = await app.request('/verticals/demo/deploy', {
      method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json', prefer: 'respond-async' },
      body: chunked(encoder.encode(`{"version":"1.0.1","snapshot":{"files":[{"path":"package.json","base64":"${escaped}"}]},"tenant":"acme"}`), 64 * 1024),
      duplex: 'half',
    } as RequestInit);
    expect(staffInflated.status, await staffInflated.clone().text()).toBe(201);
    expect(staffInflated.headers.get('preference-applied')).toBeNull();
    expect(sent.map(({ path }) => path)).toEqual(['/internal/builds', '/internal/build', '/internal/build']);
  });

  it('accepts a snapshot under the bound when its client asks, judges the pin first, and builds one over it', async () => {
    const sent: Sent[] = [];
    const app = appWith(sent, 8);
    const asked = { ...headers, prefer: 'respond-async' };
    const push = (files: string, extra = '') => app.request('/verticals/demo/deploy', {
      method: 'POST', headers: asked, body: `{"version":"1.0.0","snapshot":{"files":[${files}]}${extra}}`,
    });
    const file = '{"path":"package.json","base64":"e30="}';
    expect((await push(file, ',"tenant":"other"')).status).toBe(403);
    expect(sent).toEqual([]);
    const accepted = await push(`${file},${file}`);
    expect(accepted.status, await accepted.clone().text()).toBe(202);
    expect(await accepted.json()).toEqual({ buildId: 'b1', slug: 'acme/demo', status: '/verticals/acme%2Fdemo/deploy/b1' });
    expect(sent.map(({ path }) => path)).toEqual(['/internal/builds']);
    const over = await push(`${file},${file},${file}`);
    expect(over.status, await over.clone().text()).toBe(201);
    expect(sent.map(({ path }) => path)).toEqual(['/internal/builds', '/internal/build']);
  });
});
