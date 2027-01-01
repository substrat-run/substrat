/**
 * What the control plane logs, and files for staff, when a call to an app's own webhook fails (#4806): the
 * connection, and none of its address's mark or the error's or the provider's own words, on every path; and that a call that does not verify adds no
 * access-log row while its connection is held.
 */
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { CONNECTOR_WEBHOOK_ROUTE, connectionId, platformActorId, scopeId, tenantId, verticalConnectorBindingKey } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, PLATFORM_SWEEP_ACTOR, WEBHOOK_ADMISSION_DEFAULTS } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import { secretBoxFor } from '../src/secret-box.js';
import worker from '../src/worker.js';
import config from '../wrangler.jsonc?raw';
import { warmControlPlane } from './do-warmup.js';

const staff = platformActorId.parse(ulid());
const slug = `hub-${ulid().toLowerCase()}`;
const [t, s, conn] = [tenantId.parse(ulid()), scopeId.parse(ulid()), connectionId.parse(ulid())];
const SECRET = 'whsec-test';
const PLANTED = ['buyer@example.com', 'order-7731', 'Storgatan 12'];
const declaration = {
  provider: 'acme.hub', label: 'Hub', description: '', grants: [], events: [], sweeps: true, binds: false, dispatches: false,
  fields: [{ key: 'signingSecret', label: 'Webhook secret', secret: true, sentTo: { hosts: [] } }],
  webhook: { scheme: 'github', secretField: 'signingSecret' },
};

/** The connection's webhook address, as the control plane answers it to a person who asks. */
async function addressFrom(over: object): Promise<string | null> {
  const res = await worker.fetch(
    new Request(`https://cp.test/api/tenants/${t}/connections/${conn}/webhook-address`, { headers: { [DEV_ACTOR_HEADER]: staff } }),
    { ...env, CONNECTOR_WEBHOOKS: 'on', PLATFORM_CP_URL: 'https://cp.test', ...over } as never,
    createExecutionContext(),
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { address: string | null }).address;
}
let address = '';

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const h = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: secretBoxFor(env) });
  const v = ulid();
  await h.admin.registerVertical(staff, { slug, name: 'Hub', source: 'cli' });
  await h.admin.publishVersion(staff, { id: v, verticalSlug: slug, version: `1.0.${v.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-v`, manifestJson: JSON.stringify({ connectors: [declaration] }) } as never);
  await h.admin.setVerticalServing(staff, slug, { versionId: v, ref: `${slug}-serving`, doClasses: [], migrationTag: 'v1' });
  await h.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
  await h.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, kind: 'served' } as never);
  await h.admin.activateScope(staff, t, s);
  await h.admin.createConnection(staff, { id: conn, tenantId: t, vertical: slug, provider: 'acme.hub', label: 'Hub', secret: { signingSecret: SECRET } });
  await h.admin.putConnectorState(conn, verticalConnectorBindingKey(s), { scopeId: s, operation: 'hub/land', permission: 'hub:land', options: {}, declared: {}, boundAt: new Date().toISOString() }, { tenantId: t });
  address = (await addressFrom({}))!;
});
afterEach(() => vi.restoreAllMocks());

it('answers no address where the control plane takes no webhook', async () => {
  for (const off of [{ CONNECTOR_WEBHOOKS: undefined }, { SECRET_BOX_KEY: undefined }, { PLATFORM_CP_URL: undefined }]) expect(await addressFrom(off)).toBeNull();
});

/** One delivery through the worker's own route, answered and run to its end; every line it logged. Signed and answered 200 unless `sent` says otherwise. */
async function deliver(call: () => Promise<unknown>, sent: { status?: number; init?: RequestInit; from?: string } = {}): Promise<unknown[][]> {
  const body = JSON.stringify({ n: ulid(), said: PLANTED });
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const lines: unknown[][] = [];
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line: unknown[]) => void lines.push(line));
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(address, { method: 'POST', body, headers: { 'x-hub-signature-256': `sha256=${signature}`, ...(sent.from ? { 'cf-connecting-ip': sent.from } : {}) }, ...sent.init }),
    { ...env, CONNECTOR_WEBHOOKS: 'on', CONNECTOR_CALLS: { call } } as never,
    ctx,
  );
  expect(res.status).toBe(sent.status ?? 200);
  await waitOnExecutionContext(ctx);
  // The mark is what admits a call past the first limit, so no line of any call holds it.
  expect(shown(lines)).not.toContain(address.split('.').at(-1));
  return lines;
}
/** Staff's row of a failure of this connection's calls, as the directory holds it. */
const staffsRow = async (facts: string) => {
  const h = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const rows = await h.admin.listOpsFailures(staff, { vertical: slug, operation: 'webhook.connector:acme.hub' });
  return rows.filter((row) => row.tenantId === null && row.message === `connection ${conn} of tenant ${t}: ${facts}`);
};
/** A logged value as the log shows it: an error's message and stack are not its JSON. */
const shown = (lines: unknown[][]) => lines.flat().map((v) => (v instanceof Error ? `${v.message} ${v.stack}` : typeof v === 'string' ? v : JSON.stringify(v))).join('\n');

const nothing = async () => ({ status: 200, body: { ok: true, result: { scopes: [], more: false }, state: [], uses: [] } });
const answers = (body: object) => async () => ({ status: 200, body });
const says = PLANTED.join(', ');
const ran = (landed: number, failed: string) => JSON.stringify({ connectorWebhook: 'ran', connectionId: conn, landed, failed: [failed] });

it('names the connection of a delivery whose run threw, by the failure\'s class', async () => {
  // The route holds the connection for a minute, so the next read of what it declares is the run's.
  await deliver(nothing, { status: 404, init: { headers: {} } });
  vi.spyOn(CloudflareScopeHost.prototype, 'versionConnectors').mockRejectedValue(new Error(`no row for ${says}`));
  const lines = await deliver(nothing);
  expect(lines).toContainEqual(['[connector-webhook] the delivery did not run', { connectionId: conn, status: null, type: 'Error', code: null }]);
  for (const word of PLANTED) expect(shown(lines)).not.toContain(word);
  expect(await staffsRow('status none, type Error, code none')).toHaveLength(1);
});

/** Every other way a call fails, with the provider's text in its body and in whatever fails; and staff's row of one that ran. */
it.each<[string, { call?: () => Promise<unknown>; status?: number; init?: () => RequestInit; line: unknown[]; row?: string }]>([
  ['a call that is not signed', { status: 404, init: () => ({ headers: { 'x-github-event': says } }), line: [`[connector-webhook] ${conn}: no X-Hub-Signature-256 signature`] }],
  ['a call with a wrong signature', { status: 404, init: () => ({ headers: { 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` } }), line: [`[connector-webhook] ${conn}: the signature does not match the body`] }],
  [
    'a body that breaks off',
    {
      status: 500,
      init: () => ({ body: new ReadableStream({ pull: (c) => c.error(new Error(`broke off at ${says}`)) }) }),
      line: ['[connector-webhook] failed before the answer', { connectionId: conn, status: null, type: 'Error', code: null }],
    },
  ],
  ["the app's connector failed", { call: answers({ ok: false, refused: false, error: says, uses: [] }), line: [ran(0, '*')], row: 'status none, type app_failed, code none' }],
  ["the app's connector refused", { call: answers({ ok: false, refused: true, status: 422, error: says, uses: [] }), line: [ran(0, '*')], row: 'status 422, type app_refused, code none' }],
  ['the app answered a server error', { call: async () => ({ status: 503, body: says }), line: [ran(0, '*')], row: 'status 503, type app_unanswered, code none' }],
  ['the call into the app threw', { call: async () => { throw new Error(says); }, line: [ran(0, '*')], row: 'status none, type app_unanswered, code none' }],
  ['the app answered something unreadable', { call: answers({ ok: true, result: { said: says }, state: [], uses: [] }), line: [ran(0, '*')], row: 'status none, type app_answer_unreadable, code none' }],
  ['the landing failed', { call: answers({ ok: true, result: { scopes: [{ scopeId: s, land: [{ said: PLANTED }] }], more: false }, state: [], uses: [] }), line: [ran(0, s)], row: `scope ${s}: status none, type Error, code none` }],
])('logs and files none of the provider\'s words: %s', async (_what, { call, status, init, line, row }) => {
  vi.spyOn(CloudflareScopeHost.prototype, 'getConnectorScope').mockRejectedValue(new Error(`could not land ${says}`));
  const lines = await deliver(call ?? nothing, { ...(status ? { status } : {}), ...(init ? { init: init() } : {}) });
  expect(lines).toContainEqual(line);
  for (const word of PLANTED) expect(shown(lines)).not.toContain(word);
  if (row) expect(await staffsRow(row)).toHaveLength(1);
});

it('adds no access-log row for a call that does not verify, while its connection is held', async () => {
  const h = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const count = async () => (await h.admin.accessLog(staff, { actor: PLATFORM_SWEEP_ACTOR })).length;
  await deliver(nothing);
  const before = await count();
  await deliver(nothing, { status: 404, init: { headers: {} } });
  expect(await count()).toBe(before);
});

it('holds the calls without a right mark of one address to their limit, an IPv6 one by its /64, writes no line over it, and takes a marked call still', async () => {
  const lines: unknown[][] = [];
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line: unknown[]) => void lines.push(line));
  const call = async (ip: string) => {
    const ctx = createExecutionContext();
    const url = `https://cp.test${CONNECTOR_WEBHOOK_ROUTE.replace(':address', `${conn}.${'0'.repeat(64)}`)}`;
    const res = await worker.fetch(new Request(url, { method: 'POST', headers: { 'cf-connecting-ip': ip } }), { ...env, CONNECTOR_WEBHOOKS: 'on' } as never, ctx);
    await waitOnExecutionContext(ctx);
    return res.status;
  };
  const statuses: number[] = [];
  for (let n = 0; n < WEBHOOK_ADMISSION_DEFAULTS.perUnmarkedSourcePerMinute + 1; n++) statuses.push(await call(`2001:db8:1:2:${n % 2 ? 'aaaa' : 'bbbb'}::1`));
  expect([new Set(statuses.slice(0, -1)), statuses.at(-1)]).toEqual([new Set([404]), 429]);
  expect(lines).toEqual(Array(WEBHOOK_ADMISSION_DEFAULTS.perUnmarkedSourcePerMinute).fill(['[connector-webhook] an address without a right mark']));
  expect(await call('2001:db8:1:3::1')).toBe(404);
  await deliver(nothing, { from: '2001:db8:1:2::1' });
});

it('counts a call that does not verify in the binding the worker\'s copies share, after the answer, and refuses its caller there once it is over', async () => {
  const from = '203.0.113.40';
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const asked: string[] = [];
  let answer = (_: { success: boolean }): void => undefined;
  const counter = { limit: ({ key }: { key: string }) => (asked.push(key), new Promise<{ success: boolean }>((r) => { answer = r; })) };
  const forged = async () => {
    const ctx = createExecutionContext();
    const request = new Request(address, { method: 'POST', body: '{}', headers: { 'cf-connecting-ip': from, 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` } });
    const res = await worker.fetch(request, { ...env, CONNECTOR_WEBHOOKS: 'on', CONNECTOR_WEBHOOK_FAULTS: counter } as never, ctx);
    return { res, ctx };
  };
  const first = await forged();
  expect(first.res.status).toBe(404); // answered, and the counter has not
  expect(asked).toEqual([`ip:${from} ${conn}`]);
  // The counter answers later than a stop holds, and the stop counts from that answer, not from the call's arrival.
  const later = Date.now() + WEBHOOK_ADMISSION_DEFAULTS.stopForMs + 1_000;
  vi.spyOn(Date, 'now').mockReturnValue(later); // restored by the afterEach
  answer({ success: false });
  await waitOnExecutionContext(first.ctx);
  expect(warned.mock.calls).toEqual([[expect.stringMatching(new RegExp(`^\\[connector-webhook\\] ${conn}: .*shared limit`))]]);
  expect(shown(warned.mock.calls)).not.toContain(from);
  const second = await forged();
  expect([second.res.status, second.res.headers.get('retry-after')]).toEqual([429, '60']);
  await waitOnExecutionContext(second.ctx);
  expect(asked).toHaveLength(1);
});

it('gives the binding, in each environment, the limit each copy holds, and a count of its own', () => {
  const declared = [...config.matchAll(/"name": "CONNECTOR_WEBHOOK_FAULTS", "namespace_id": "(\d+)", "simple": (\{[^}]*\})/g)];
  expect(declared.map(([, , rule]) => JSON.parse(rule!))).toEqual(Array(2).fill({ limit: WEBHOOK_ADMISSION_DEFAULTS.perSourceAndConnectionPerMinute, period: 60 }));
  expect(new Set(declared.map(([, id]) => id)).size).toBe(2);
});
