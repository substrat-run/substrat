import { afterEach, describe, expect, it, vi } from 'vitest';
import { platformConnectionCall, type Env } from '../src/worker.js';

/**
 * #4315 (docs/rfc/source-item-presign.md §17): the platform's own call to a connection's storage, when
 * it signs an upload itself, leaves through this exit and meets D-98's rule as a connection's call does.
 */
const TYPED = 'storage.example.com';
const caller = (over: Record<string, unknown> = {}) => ({ tenantId: 't1', vertical: 'acme', connectionId: 'c1', connectionHost: TYPED, host: TYPED, ...over });

async function ask(url: string, who: unknown = caller(), env: Partial<Env> = {}) {
  const internet = vi.fn(async (r: Request) => (r.redirect === 'manual' ? new Response(null, { status: 301, headers: { location: 'https://elsewhere.example.org/' } }) : new Response('followed')));
  vi.stubGlobal('fetch', internet);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const points: { blobs: string[]; indexes: string[] }[] = [];
  const res = await platformConnectionCall(new Request(url, { method: 'HEAD' }), who, {
    PLATFORM_BASE_DOMAINS: 'substrat.run',
    PLATFORM_CP_URL: 'https://console.substrat.net',
    SUBSTRAT_PLATFORM_DOMAINS: 'substrat.run,substrat.net',
    ANALYTICS: { writeDataPoint: (p: never) => void points.push(p) } as unknown as AnalyticsEngineDataset,
    ...env,
  } as Env);
  return { status: res.status, sent: internet.mock.calls.length, points };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a platform connection call (#4315)', () => {
  it('reaches the typed host, or one bucket in front of it, follows no redirect, and is metered as connection for the app and tenant', async () => {
    const out = await ask(`https://${TYPED}/archive/a`);
    expect(out.status).toBe(301);
    expect(out.sent).toBe(1);
    expect(out.points[0]).toMatchObject({ blobs: [TYPED, 'connection', 't1'], indexes: ['acme'] });
    expect((await ask(`https://archive.${TYPED}/a`, caller({ host: `archive.${TYPED}` }))).sent).toBe(1);
  });

  it.each<[string, string, unknown, Partial<Env>]>([
    ['a host the caller did not name', 'https://other.example.com/', caller(), {}],
    ['two labels in front of the typed host', `https://a.b.${TYPED}/`, caller({ host: `a.b.${TYPED}` }), {}],
    ['another host named as the bucket host', 'https://other.example.com/', caller({ host: 'other.example.com' }), {}],
    ['http', `http://${TYPED}/`, caller(), {}],
    ['another port', `https://${TYPED}:9000/`, caller(), {}],
    ["a host of the platform's", 'https://docs.substrat.net/', caller({ connectionHost: 'docs.substrat.net', host: 'docs.substrat.net' }), {}],
    ["an exit that does not name the platform's domains", `https://${TYPED}/`, caller(), { SUBSTRAT_PLATFORM_DOMAINS: undefined }],
    ['a caller naming no connection', `https://${TYPED}/`, { host: TYPED }, {}],
  ])('refuses %s, with nothing sent', async (_name, url, who, env) => {
    expect(await ask(url, who, env)).toMatchObject({ status: 403, sent: 0 });
  });
});
