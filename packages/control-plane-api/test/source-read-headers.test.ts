import { describe, expect, it } from 'vitest';
import { sourceHeaderCheckKey, type Connection, type ScopeId, type SourcePresignAnswer, type SourcePresignRequest, type TenantId } from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import {
  checkSourceReadHeaders,
  sourceHeaderCheckFact,
  sourceReadHeadersAdmit,
  type SourceHeaderCheckFetch,
  type SourcePresignPrepared,
} from '../src/index.js';

/**
 * #4315 §4.9: the header check. The connector samples one file under the bound folder and signs it with
 * values no stored object carries; the platform judges the link, holds it to D-98's typed-host rule at
 * the moment of sending, reads one byte without following a redirect, and records the outcome on the
 * connection — the host, the time and the outcome, never the item or the link.
 */
const TENANT = '01JZ0000000000000000TEN001' as TenantId;
const SCOPE = '01JZ0000000000000000SCP001' as ScopeId;
const NOW = Date.parse('2026-12-24T12:00:00Z');
const HOST = 'files.example.net';
const OWN = ['substrat.run', 'substrat.net'];
const NONCE = 'n0nce';
const TYPE = `application/x-${NONCE}`;
const DISPOSITION = `attachment; filename="${NONCE}.bin"`;
const KEY = sourceHeaderCheckKey(HOST);
const ITEM = 'reports/report.pdf';

function link(over: { origin?: string; path?: string; type?: string; disposition?: string } = {}): string {
  const params: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': 'AKIDEXAMPLE/20261224/us-east-1/s3/aws4_request',
    'X-Amz-Date': '20261224T120000Z',
    'X-Amz-Expires': '60',
    'X-Amz-SignedHeaders': 'host',
    'X-Amz-Signature': 'a'.repeat(64),
    'response-content-type': over.type ?? TYPE,
    'response-content-disposition': over.disposition ?? DISPOSITION,
  };
  const query = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  return `${over.origin ?? `https://${HOST}`}${over.path ?? '/archive/team/reports/report.pdf'}?${query}`;
}

const resolved = { itemId: ITEM, path: 'team/reports/report.pdf', size: 2048, contentType: 'text/html', etag: null };
const signedOk = (over: Partial<Extract<SourcePresignAnswer, { ok: true }>> = {}): SourcePresignAnswer => ({
  ok: true,
  resolved,
  url: link(),
  expiresAt: '2026-12-24T12:01:00.000Z',
  ...over,
});

const connection = { id: 'conn-1', tenantId: TENANT, vertical: 'files', provider: 'acme.files', status: 'active', ownerScopeId: null } as unknown as Connection;

type Answer = { status: number; type?: string; headers?: Record<string, string> } | 'throws';

function world(
  over: {
    sample?: { ok: true; itemId: string | null } | { ok: false };
    sign?: { ok: true; answer: SourcePresignAnswer } | { ok: false };
    answer?: Answer;
    typedHost?: string;
    platformDomains?: readonly string[];
    stored?: unknown;
    /** One connection's state, shared by two bindings of it. */
    state?: Map<string, unknown>;
    /** A virtual-hosted binding to this bucket: its links go to `<bucket>.<host>`. */
    bucket?: string;
  } = {},
) {
  const state = over.state ?? new Map<string, unknown>(over.stored === undefined ? [] : [[KEY, over.stored]]);
  const host = {
    admin: {
      getConnectorState: async (id: string, key: string, at: { tenantId: string }) => (id === connection.id && at.tenantId === TENANT ? state.get(key) ?? null : null),
      putConnectorState: async (id: string, key: string, value: unknown, at: { tenantId: string }) => {
        expect([id, at.tenantId]).toEqual([connection.id, TENANT]);
        state.set(key, value);
      },
    },
  } as unknown as ScopeHost;
  const signs: SourcePresignRequest[] = [];
  const fetched: { url: string; init: Parameters<SourceHeaderCheckFetch>[1] }[] = [];
  const faults: string[] = [];
  let samples = 0;
  const prepared: Extract<SourcePresignPrepared, { ok: true }> = {
    ok: true,
    binding: {
      scopeId: SCOPE,
      operation: 'files/land',
      permission: 'files:land',
      options: { fileSourceRoot: { bucket: over.bucket ?? 'archive', prefix: 'team' } },
      declared: {},
      boundAt: '2026-12-01T00:00:00.000Z',
    } as never,
    presign: { scheme: 's3-sigv4', urlStyle: over.bucket ? 'virtual-hosted' : 'path' },
    typedHost: over.typedHost ?? HOST,
    sample: async () => ((samples += 1), over.sample ?? { ok: true, itemId: ITEM }),
    sign: async (request) => (
      signs.push(request),
      over.sign ?? { ok: true, answer: signedOk(over.bucket ? { url: link({ origin: `https://${over.bucket}.${HOST}`, path: '/team/reports/report.pdf' }) } : {}) }
    ),
  };
  const answer = over.answer ?? { status: 206, headers: { 'content-type': TYPE, 'content-disposition': DISPOSITION } };
  const fetch: SourceHeaderCheckFetch = async (url, init) => {
    fetched.push({ url, init });
    if (answer === 'throws') throw new TypeError(`network connection lost while fetching ${url}`);
    return { status: answer.status, type: (answer.type ?? 'basic') as ResponseType, headers: new Headers(answer.headers ?? {}), body: null };
  };
  const deps = { host, fetch, platformDomains: over.platformDomains ?? OWN, now: () => NOW, nonce: () => NONCE, linkRefused: (_: Connection, why: string) => void faults.push(why) };
  return {
    check: () => checkSourceReadHeaders(deps, connection, prepared),
    admit: () => sourceReadHeadersAdmit(deps, connection, prepared),
    stored: () => state.get(KEY),
    state,
    signs,
    fetched,
    faults,
    samples: () => samples,
  };
}

describe('the header check (#4315, §4.9)', () => {
  it('passes a server that answers the bound values, after one ranged GET that follows no redirect', async () => {
    const w = world();
    expect(await w.check()).toEqual({ host: HOST, checkedAt: '2026-12-24T12:00:00.000Z', outcome: 'verified' });
    expect(w.signs).toEqual([{ itemId: ITEM, method: 'GET', expiresInSeconds: 60, respond: { contentType: TYPE, contentDisposition: DISPOSITION } }]);
    expect(w.fetched).toHaveLength(1);
    expect(w.fetched[0]!.url).toBe(link());
    expect(w.fetched[0]!.init).toMatchObject({ method: 'GET', headers: { range: 'bytes=0-0' }, redirect: 'manual' });
    expect(w.fetched[0]!.init.signal).toBeInstanceOf(AbortSignal);
    // The record names the host, the time and the outcome: no item, no link, no nonce.
    expect(JSON.stringify(w.stored())).not.toMatch(/report|X-Amz|n0nce|archive/);
  });

  it.each([
    ['ignores the values and serves the stored type', { status: 200, headers: { 'content-type': 'text/html', 'content-disposition': DISPOSITION } }, 'ignored'],
    ['ignores the disposition', { status: 206, headers: { 'content-type': TYPE } }, 'ignored'],
    ['redirects the signed read', { status: 302, headers: { location: 'https://10.0.0.5/x' } }, 'redirected'],
    ['answers an opaque redirect', { status: 0, type: 'opaqueredirect' }, 'redirected'],
    ['refuses the signed read', { status: 403, headers: { 'content-type': TYPE, 'content-disposition': DISPOSITION } }, 'unreachable'],
    ['fails on the network (a name that now points somewhere private)', 'throws', 'unreachable'],
  ] as const)('does not pass a server that %s, and fetches once', async (_, answer, outcome) => {
    const w = world({ answer: answer as Answer });
    expect((await w.check()).outcome).toBe(outcome);
    expect(w.fetched).toHaveLength(1);
    // The runtime's error carried the link; the record does not.
    expect(JSON.stringify(w.stored())).not.toMatch(/X-Amz|https?:/);
  });

  it.each([
    ['a host named by its address', 'https://10.0.0.5', ['substrat.run']],
    ['the platform\'s own domain', 'https://files.substrat.run', ['substrat.run']],
    ['a deployment that names no platform domain', `https://${HOST}`, []],
  ] as const)('sends nothing to %s (D-98 at the moment of sending)', async (_, origin, platformDomains) => {
    const typedHost = new URL(origin).hostname;
    const w = world({ typedHost, platformDomains, sign: { ok: true, answer: signedOk({ url: link({ origin }) }) } });
    expect((await w.check()).outcome).toBe('unreachable');
    expect(w.fetched).toEqual([]);
  });

  it.each([
    ['another host', { url: link({ origin: 'https://evil.example.org' }) }],
    ['http', { url: link({ origin: `http://${HOST}` }) }],
    ['another port', { url: link({ origin: `https://${HOST}:8443` }) }],
    ['the item\'s own type instead of the check\'s', { url: link({ type: 'application/pdf' }) }],
    ['an item outside the folder', { resolved: { ...resolved, path: 'elsewhere/report.pdf' } }],
  ])('drops a link to %s unsent, and counts a fault where the link was at fault', async (_, answer) => {
    const w = world({ sign: { ok: true, answer: signedOk(answer) } });
    expect((await w.check()).outcome).toBe('refused');
    expect(w.fetched).toEqual([]);
    expect(w.faults.join(' ')).not.toMatch(/X-Amz|https?:/);
  });

  it.each([
    ['the folder holds no file', { sample: { ok: true, itemId: null } }, 'no-file', 0],
    ['the sample call failed', { sample: { ok: false } }, 'unreachable', 0],
    ['the sample is not an item id', { sample: { ok: true, itemId: '../etc/passwd' } }, 'refused', 0],
    ['the signing call failed', { sign: { ok: false } }, 'unreachable', 1],
    ['the connector could not reach its storage', { sign: { ok: true, answer: { ok: false, refused: 'unreachable' } } }, 'unreachable', 1],
    ['the connector refused (the credential)', { sign: { ok: true, answer: { ok: false, refused: 'credential' } } }, 'refused', 1],
  ] as const)('records %s, and fetches nothing', async (_, over, outcome, signs) => {
    const w = world(over as never);
    expect((await w.check()).outcome).toBe(outcome);
    expect(w.signs).toHaveLength(signs);
    expect(w.fetched).toEqual([]);
  });

  it('tells the person testing the connection the outcome, naming no file or link', () => {
    expect(sourceHeaderCheckFact({ host: HOST, checkedAt: 'x', outcome: 'verified' })).toEqual({ label: 'Files open in a browser', value: expect.stringMatching(/^yes/) });
    expect(sourceHeaderCheckFact({ host: HOST, checkedAt: 'x', outcome: 'ignored' }).value).toMatch(/^no: the storage ignores/);
  });
});

describe('admitting a browser link (#4315, §4.9, §4.13 row 6)', () => {
  const at = (ms: number) => new Date(NOW - ms).toISOString();
  const HOUR = 3_600_000;

  it('admits on a stored pass for the current address without calling anyone', async () => {
    const w = world({ stored: { host: HOST, checkedAt: at(HOUR), outcome: 'verified' } });
    expect(await w.admit()).toBe(true);
    expect([w.samples(), w.signs.length, w.fetched.length]).toEqual([0, 0, 0]);
  });

  it('checks again after the address changed, and refuses when the new server ignores the values', async () => {
    const w = world({ stored: { host: 'old.example.net', checkedAt: at(HOUR), outcome: 'verified' }, answer: { status: 200, headers: { 'content-type': 'text/html' } } });
    expect(await w.admit()).toBe(false);
    expect(w.fetched).toHaveLength(1);
    expect(w.stored()).toMatchObject({ host: HOST, outcome: 'ignored' });
  });

  it('checks a pass that aged out, and admits when it passes again', async () => {
    const w = world({ stored: { host: HOST, checkedAt: at(8 * 24 * HOUR), outcome: 'verified' } });
    expect(await w.admit()).toBe(true);
    expect(w.fetched).toHaveLength(1);
    expect(w.stored()).toMatchObject({ checkedAt: '2026-12-24T12:00:00.000Z', outcome: 'verified' });
  });

  it('refuses a failure inside the retry interval without calling the server, and checks again after it', async () => {
    const recent = world({ stored: { host: HOST, checkedAt: at(HOUR / 2), outcome: 'ignored' } });
    expect(await recent.admit()).toBe(false);
    expect([recent.samples(), recent.fetched.length]).toEqual([0, 0]);
    const older = world({ stored: { host: HOST, checkedAt: at(HOUR), outcome: 'ignored' } });
    expect(await older.admit()).toBe(true);
    expect(older.fetched).toHaveLength(1);
  });

  it('checks a connection never checked, and records an empty folder without admitting', async () => {
    const w = world({ sample: { ok: true, itemId: null } });
    expect(await w.admit()).toBe(false);
    expect(w.stored()).toMatchObject({ host: HOST, outcome: 'no-file' });
  });

  it('records a virtual-hosted pass for the one bucket server it reached: another binding of the connection is checked apart', async () => {
    const state = new Map<string, unknown>();
    const honours = world({ state, bucket: 'a-files' });
    expect(await honours.admit()).toBe(true);
    expect(state.get(sourceHeaderCheckKey(`a-files.${HOST}`))).toMatchObject({ host: `a-files.${HOST}`, outcome: 'verified' });
    // The same connection, bound by another scope to bucket B, whose server ignores the overrides.
    const ignores = world({ state, bucket: 'b-files', answer: { status: 206, headers: { 'content-type': 'text/html' } } });
    expect(await ignores.admit()).toBe(false);
    expect(ignores.fetched.map((f) => new URL(f.url).host)).toEqual([`b-files.${HOST}`]);
    // A pass on the path-style host admits no virtual-hosted link either.
    const pathPass = new Map<string, unknown>([[KEY, { host: HOST, checkedAt: new Date(NOW - 60_000).toISOString(), outcome: 'verified' }]]);
    const restyled = world({ state: pathPass, bucket: 'archive', answer: { status: 206, headers: {} } });
    expect(await restyled.admit()).toBe(false);
    expect(restyled.fetched).toHaveLength(1);
  });
});
