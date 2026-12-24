/**
 * The reference and the documents it renders are platform plumbing; the auth stays with the app.
 *
 * The page used to read the app's own `/openapi.json`, and only an app that wrote that route had
 * one. The scaffold and every app the builder generated wrote none, so their `/api/docs` explained
 * that the app "has not made its API specification available", on the dev server and hosted
 * alike. A route at the origin's root was the wrong home for it anyway: a dev server's Vite proxy
 * forwards `/api` and a hosted app with static assets runs its worker first for `/api/*`, so a
 * root `/openapi.json` reached neither unless each app remembered to route it.
 *
 * So the document sits beside the page, at `${base}/openapi.json`, rendered from the operations
 * the mount was handed: the catalog the REST routes and the MCP tools are rendered from, so the
 * three cannot describe different surfaces. It is read through the app's own `resolveStub`, the
 * same door every route takes, because the document enumerates the surface.
 *
 * The event contract (#3691) sits beside it at `${base}/asyncapi.json`, behind the same door: the
 * AsyncAPI 3 document the kernel's `deliveryContractOf` builds from the registered modules, the
 * function `tools/asyncapi-emit.mts` writes a vertical's checked-in `asyncapi.json` with. The page
 * offers the two as one Scalar reference with a document switch. An app whose modules send and
 * receive nothing, or a mount handed no modules, has no event document (a 404 there), and the page
 * renders the HTTP reference alone, as it did before.
 */
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { declaredPayloadsOf, deliveryContractOf, type ContractManifest } from '@substrat-run/kernel';
import { carriesAct, servedPathOf } from './mcp-guard.js';

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>API reference</title>
<style>body{margin:0}#status{font:16px system-ui;padding:24px}</style>
</head>
<body>
<div id="status" role="status">Loading API reference…</div><div id="app"></div>
<script src="./docs/renderer.js"></script>
<script>
(async () => {
  const status = document.getElementById('status');
  const read = (path) => fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
  // The event contract is optional: started beside the HTTP document, never waited on before it,
  // and given a bounded time (its body included). None, refused, unreadable or late leaves the
  // HTTP reference as the whole page.
  const eventsLoad = read('./asyncapi.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  try {
    const response = await read('./openapi.json');
    if (response.status === 401) {
      status.textContent = 'Sign in to the app, then reload this reference. ';
      const link = document.createElement('a'); link.href = '/'; link.textContent = 'Open app'; status.append(link);
      return;
    }
    if (response.status === 403) throw new Error('Your account cannot access this API specification.');
    if (!response.ok) throw new Error('The app has not made its API specification available (' + response.status + ').');
    const content = await response.json().catch(() => {
      throw new Error('The app did not return an OpenAPI specification.');
    });
    if (!content || !content.openapi || !content.paths) throw new Error('The app did not return an OpenAPI specification.');
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), 5000); });
    const contract = await Promise.race([eventsLoad, late]);
    clearTimeout(timer);
    const hasEvents = Boolean(contract && contract.asyncapi && contract.channels && Object.keys(contract.channels).length > 0);
    if (!window.Scalar) throw new Error('The API reference renderer could not load. Reload to try again.');
    Scalar.createApiReference('#app', hasEvents
      ? {
          sources: [
            { title: 'HTTP API', slug: 'http', content, default: true },
            { title: 'Events', slug: 'events', content: contract },
          ],
          hideClientButton: true,
        }
      : { content, hideClientButton: true });
    status.remove();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'Unable to load the API specification.';
  }
})();
</script>
</body></html>`;

/**
 * The renderer, unpacked: a stream of the 4.75 MB script the page loads. The module holding it is
 * imported here, on the first request for the script, and not at the top of the file: a static
 * import puts the renderer's source text on the heap of every vertical's worker for its whole life,
 * about a fifth of the startup budget, to serve a page few requests ask for. The bytes are gzipped
 * in that module and unpacked with the runtime's `DecompressionStream`, so nothing holds the
 * unpacked script between requests.
 */
async function rendererScript(): Promise<ReadableStream<Uint8Array>> {
  const { DOCS_RENDERER_GZIP_BASE64 } = await import('./docs-renderer.generated.js');
  const packed = Uint8Array.from(atob(DOCS_RENDERER_GZIP_BASE64), (char) => char.charCodeAt(0));
  return new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'));
}

export interface ApiDocsMount {
  /** The mount's base path: the page is `${base}/docs`, the document `${base}/openapi.json`. */
  readonly base: string;
  /** The document. Called on the first request that reaches it, and kept. */
  readonly document: () => Record<string, unknown>;
  /** The app's own door: throws (a 401, for nobody signed in) when the caller may not read it. */
  readonly authenticate: (c: Context) => Promise<unknown>;
  /**
   * The event contract, served at `${base}/asyncapi.json` behind the same door, given the HTTP
   * document it is offered beside. Called on the first request that reaches it, and kept;
   * `undefined` (the app sends and receives nothing) answers 404. Absent, no route is mounted.
   */
  readonly events?: (document: Record<string, unknown>) => Record<string, unknown> | undefined;
  /**
   * The app's typed client (#4395): the file the release holds, served as it is at `${base}/client.ts`
   * behind the same door as the document, with its SHA-256 as `ETag`. The worker renders nothing.
   * Absent, the route answers 404 and says what to declare.
   */
  readonly client?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const registered = (app: Hono<any, any, any>, path: string): boolean =>
  app.routes.some((route) => route.method === 'GET' && route.path === servedPathOf(app, path));

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Repeated mounts share one reference; a route the app registered first takes precedence. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mountApiDocs(app: Hono<any, any, any>, mount: ApiDocsMount): void {
  const page = `${mount.base}/docs`;
  if (!registered(app, page)) {
    app.get(page, (c) => c.html(HTML));
  }
  if (!registered(app, `${page}/renderer.js`)) {
    app.get(`${page}/renderer.js`, async (c) => c.body(await rendererScript(), 200, {
      'Content-Type': 'text/javascript; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    }));
  }
  let built: Record<string, unknown> | undefined;
  const documentOf = () => (built ??= mount.document());
  /** Like every operation route: a delegated token is for the MCP endpoint only (#1824). */
  const admit = async (c: Context) => {
    if (carriesAct(c.req.header('authorization'))) {
      throw new HTTPException(401, { message: 'a delegated token is accepted only at the MCP endpoint' });
    }
    await mount.authenticate(c);
  };
  const documentPath = `${mount.base}/openapi.json`;
  if (!registered(app, documentPath)) {
    app.get(documentPath, async (c) => {
      await admit(c);
      return c.json(documentOf());
    });
  }
  const clientPath = `${mount.base}/client.ts`;
  if (!registered(app, clientPath)) {
    const source = mount.client;
    let etag: Promise<string> | undefined;
    app.get(clientPath, async (c) => {
      await admit(c);
      if (source === undefined) {
        throw new HTTPException(404, {
          message: 'this app serves no client: declare `substrat.client` in its package.json and run `substrat client`, then push',
        });
      }
      etag ??= sha256Hex(source).then((hex) => `"${hex}"`);
      const tag = await etag;
      const headers = { ETag: tag, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' };
      if ((c.req.header('if-none-match') ?? '').split(',').some((t) => t.trim() === tag)) return c.body(null, 304, headers);
      return c.body(source, 200, { ...headers, 'Content-Type': 'application/typescript; charset=utf-8' });
    });
  }
  const events = mount.events;
  const eventsPath = `${mount.base}/asyncapi.json`;
  if (events !== undefined && !registered(app, eventsPath)) {
    // A route the app registered at the document's path first is the HTTP document the page shows,
    // so the event contract is named from that one, read through the app as the page reads it.
    const ownDocument = registered(app, documentPath);
    let contract: { value: Record<string, unknown> | undefined } | undefined;
    app.get(eventsPath, async (c) => {
      await admit(c);
      contract ??= { value: events((ownDocument ? await servedDocument(app, c, documentPath) : undefined) ?? documentOf()) };
      if (contract.value === undefined) {
        throw new HTTPException(404, { message: 'this app sends and receives no events' });
      }
      return c.json(contract.value);
    });
  }
}

/** The HTTP document an app's own route serves, as the caller would read it, or `undefined`. */
async function servedDocument(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app: Hono<any, any, any>,
  c: Context,
  documentPath: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const url = new URL(servedPathOf(app, documentPath), c.req.url);
    const response = await app.request(url, { headers: c.req.raw.headers }, c.env);
    if (!response.ok) return undefined;
    const body = (await response.json()) as unknown;
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** A registered module, as much of it as the event contract reads. */
export type EventContractModule = Parameters<typeof declaredPayloadsOf>[0][number] & { readonly manifest: ContractManifest };

/**
 * The event contract a vertical's reference offers (#3691): `deliveryContractOf` over the modules
 * the host registers, with the payloads their declarations state — the document
 * `tools/asyncapi-emit.mts` checks in as `asyncapi.json`, named here for the HTTP document beside it
 * (its title and version) rather than the package, which a running worker does not know.
 * `undefined` when no module sends or receives an event.
 */
export function eventContractOf(
  modules: readonly EventContractModule[],
  document: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const manifests = modules.map((m) => m.manifest);
  if (!manifests.some((m) => m.events.emits.length > 0 || m.events.consumes.length > 0)) return undefined;
  const info = (document['info'] ?? {}) as { title?: unknown; version?: unknown };
  return deliveryContractOf({
    title: typeof info.title === 'string' && info.title ? info.title : 'API',
    version: typeof info.version === 'string' && info.version ? info.version : '0',
    modules: manifests,
    payloads: declaredPayloadsOf(modules),
  });
}
