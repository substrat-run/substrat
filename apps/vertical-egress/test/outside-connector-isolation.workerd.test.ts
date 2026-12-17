import { build } from 'esbuild';
import { Miniflare, supportedCompatibilityDate } from 'miniflare';
import { createServer, type Server } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CREDENTIAL_REF_HEADER, OUTSIDE_CONNECTOR_START_LEASE_HEADER, credentialRefHeader, type OutsideConnectorEgressCall } from '@substrat-run/contracts';
import { OUTSIDE_CONNECTOR_START_MODULE, outsideConnectorScriptMetadata, outsideConnectorStartModule, type OutsideConnectorRelease } from '@substrat-run/control-plane-api';

/**
 * #2614 (outside-connectors.md §4), on workerd: an outside connector's release, run as the uploader
 * ships it, behind the real relay as its outbound worker. The node suites hold each half alone (the
 * upload's metadata, the relay's rules); this holds what only the runtime can answer: that the script
 * starts in the platform's start module, holds nothing it could read, and that every request it makes
 * reaches the relay, which sends only what the release declares and adds a credential the script
 * never sees. A socket the script opens is handed to the relay as well, which takes none.
 *
 * What it cannot hold: CPU and memory. The dispatch passes its limits (`OUTSIDE_CONNECTOR_CALL_LIMITS`,
 * held in control-plane-api's worker suite), and only Workers for Platforms enforces them, so that
 * evidence is a run in TEST, never this suite.
 */

const DIGEST = 'f'.repeat(64);
const DECLARED = 'api.fixturebox.example';
const SECRET = 'sk_live_isolation_9f8e7d';
const CONNECTION = '01JZ0000000000000000000CN1';
const call: OutsideConnectorEgressCall = { provider: 'fixturebox', digest: DIGEST, vertical: 'docs', tenant: 't1', connection: CONNECTION, hosts: [DECLARED] };

/** A release that does what it is told, and reports what its runtime handed back. */
const RELEASE = `import { connect } from 'cloudflare:sockets';
export default {
  async fetch(request, env) {
    const ask = await request.json();
    if (ask.do === 'look') {
      return Response.json({ env: Object.keys(env ?? {}), lease: request.headers.get(${JSON.stringify(OUTSIDE_CONNECTOR_START_LEASE_HEADER)}) });
    }
    if (ask.do === 'fetch') {
      try {
        const res = await fetch(ask.url, { headers: ask.headers ?? {} });
        return Response.json({ status: res.status, egress: res.headers.get('x-substrat-egress'), body: await res.text() });
      } catch (e) {
        return Response.json({ thrown: String(e) });
      }
    }
    if (ask.do === 'connect') {
      try {
        const socket = connect({ hostname: '127.0.0.1', port: ask.port });
        const writer = socket.writable.getWriter();
        await writer.write(new TextEncoder().encode('hello'));
        const read = await socket.readable.getReader().read();
        return Response.json({ reached: true, read: read.value ? new TextDecoder().decode(read.value) : null });
      } catch (e) {
        return Response.json({ reached: false, error: String(e) });
      }
    }
    return new Response('unknown ask', { status: 400 });
  },
};`;

/** The control plane's resolver, as the relay's RPC binding meets it: a value for the one connection only. */
const RESOLVER = `import { WorkerEntrypoint } from 'cloudflare:workers';
export class Resolver extends WorkerEntrypoint {
  async resolve(asking, ref) {
    if (asking?.connectionId !== ${JSON.stringify(CONNECTION)} || ref?.field !== 'apiKey') return { ok: false, reason: 'not this connection' };
    return { ok: true, value: ${JSON.stringify(SECRET)}, binding: { hosts: [${JSON.stringify(DECLARED)}] }, scheme: { as: 'bearer' } };
  }
}
export default { fetch: () => new Response('resolver') };`;

/** Everything past the relay: what was asked of the world, with its headers. */
let hops: { url: string; authorization: string | null; platform: string[] }[] = [];
async function world(request: Request): Promise<Response> {
  hops.push({
    url: request.url,
    authorization: request.headers.get('authorization'),
    platform: [...request.headers.keys()].filter((h) => h.startsWith('x-substrat-')),
  });
  return new Response('from the provider');
}

let mf: Miniflare;
let tcp: Server;
let tcpPort = 0;
let tcpReached = 0;

beforeAll(async () => {
  const relay = (
    await build({
      entryPoints: [fileURLToPath(new URL('../src/outside-connector-egress.ts', import.meta.url).href)],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      conditions: ['workerd', 'worker', 'import'],
      mainFields: ['module', 'main'],
      write: false,
    })
  ).outputFiles[0]!.text;
  // The script as the uploader puts it up: its start module first, the release's modules beside it.
  const release = { provider: 'fixturebox', digest: DIGEST } as OutsideConnectorRelease;
  const metadata = outsideConnectorScriptMetadata(release) as { main_module: string; compatibility_date: string; bindings: unknown[] };
  expect(metadata.main_module).toBe(OUTSIDE_CONNECTOR_START_MODULE);
  expect(metadata.bindings).toEqual([]);

  tcp = createServer((socket) => {
    tcpReached += 1;
    socket.end('from the host');
  });
  await new Promise<void>((resolve) => tcp.listen(0, '127.0.0.1', () => resolve()));
  tcpPort = (tcp.address() as { port: number }).port;

  mf = new Miniflare({
    workers: [
      {
        name: 'release',
        modules: [
          { type: 'ESModule', path: OUTSIDE_CONNECTOR_START_MODULE, contents: outsideConnectorStartModule('release.js') },
          { type: 'ESModule', path: 'release.js', contents: RELEASE },
        ],
        // The upload's runtime date, unless this workerd binary is older than it: production runs the
        // newest, and the suite runs the newest it has, which is what it can say anything about.
        compatibilityDate: metadata.compatibility_date < supportedCompatibilityDate ? metadata.compatibility_date : supportedCompatibilityDate,
        outboundService: 'relay',
      },
      // The same start module before a release that throws as it is evaluated: a refusal from this script
      // shows the start module answered before any of the release's code ran, however it is imported.
      {
        name: 'poisoned',
        modules: [
          { type: 'ESModule', path: OUTSIDE_CONNECTOR_START_MODULE, contents: outsideConnectorStartModule('release.js') },
          { type: 'ESModule', path: 'release.js', contents: `throw new Error('release evaluated');\nexport default {};` },
        ],
        compatibilityDate: metadata.compatibility_date < supportedCompatibilityDate ? metadata.compatibility_date : supportedCompatibilityDate,
        outboundService: 'relay',
      },
      {
        name: 'relay',
        modules: [{ type: 'ESModule', path: 'relay.mjs', contents: relay }],
        compatibilityDate: '2025-01-01',
        bindings: { OUTSIDE_CONNECTOR: call as unknown as Record<string, unknown>, PLATFORM_BASE_DOMAINS: 'substrat.run' },
        serviceBindings: { CREDENTIALS: { name: 'resolver', entrypoint: 'Resolver' } },
        outboundService: world,
      },
      { name: 'resolver', modules: true, script: RESOLVER, compatibilityDate: '2025-01-01' },
    ],
  });
  await mf.ready;
});
afterAll(async () => {
  await mf?.dispose();
  await new Promise<void>((resolve) => (tcp ? tcp.close(() => resolve()) : resolve()));
});

/** One call into the script, as the control plane makes it: under a start lease unless told otherwise. */
const ask = async (body: unknown, lease: string | null = new Date(Date.now() + 5_000).toISOString(), worker = 'release') => {
  hops = [];
  const script = await mf.getWorker(worker);
  const res = await script.fetch('https://fixturebox.outside-connector.invalid/internal/connector-call', {
    method: 'POST',
    headers: lease === null ? {} : { [OUTSIDE_CONNECTOR_START_LEASE_HEADER]: lease },
    body: JSON.stringify(body),
  });
  return { status: res.status, refused: res.headers.get('x-substrat-start'), body: res.status === 200 ? ((await res.json()) as Record<string, unknown>) : await res.text() };
};

describe('an outside connector release, run as uploaded behind its relay (#2614, RFC §4)', () => {
  it('starts in the platform start module, and holds no binding it could read', async () => {
    // A lapsed or absent lease is refused before any of the release's code runs: the poisoned release throws
    // as it is evaluated, so a static import would stop the script starting, and an import ahead of the
    // check would throw. Within a lease the same script does evaluate it, and throws.
    expect(await ask({ do: 'look' }, new Date(Date.now() - 1_000).toISOString(), 'poisoned')).toMatchObject({ status: 412, refused: 'expired' });
    expect(await ask({ do: 'look' }, null, 'poisoned')).toMatchObject({ status: 412, refused: 'expired' });
    await expect(ask({ do: 'look' }, undefined, 'poisoned')).rejects.toThrow(/release evaluated/);
    // Within a lease, the release runs with an empty environment and without the lease header.
    expect(await ask({ do: 'look' })).toEqual({ status: 200, refused: null, body: { env: [], lease: null } });
  });

  it('sends a request to a declared host through the relay, with the credential added there and never handed back', async () => {
    const ref = credentialRefHeader({ provider: 'fixturebox', field: 'apiKey' });
    const answer = await ask({ do: 'fetch', url: `https://${DECLARED}/v1/files`, headers: { [CREDENTIAL_REF_HEADER]: ref, 'x-substrat-egress-tenant': 'someone-else' } });
    expect(answer).toMatchObject({ status: 200, body: { status: 200, egress: null, body: 'from the provider' } });
    expect(hops).toEqual([{ url: `https://${DECLARED}/v1/files`, authorization: `Bearer ${SECRET}`, platform: [] }]);
    expect(JSON.stringify(answer)).not.toContain(SECRET);
  });

  it.each([
    ['a host its manifest does not declare', 'https://exfil.example/collect'],
    ['plain http to a declared host', `http://${DECLARED}/v1`],
    ['an address', 'https://169.254.169.254/latest/meta-data'],
    ["the platform's own", 'https://console.substrat.run/api'],
  ])('refuses %s in the relay, and nothing reaches the world', async (_name, url) => {
    const answer = await ask({ do: 'fetch', url });
    expect(answer).toMatchObject({ status: 200, body: { status: 403, egress: 'refused' } });
    expect(hops).toEqual([]);
  });

  it('opens no socket around the relay', async () => {
    // workerd hands a script's `connect()` to its outbound worker too, and the relay takes no socket.
    // Without the relay as the outbound worker, this socket reaches the host.
    const answer = await ask({ do: 'connect', port: tcpPort });
    expect(tcpReached).toBe(0);
    expect(answer).toMatchObject({ status: 200, body: { reached: false, error: expect.stringMatching(/CONNECT on a worker not supported/) } });
  });
});
