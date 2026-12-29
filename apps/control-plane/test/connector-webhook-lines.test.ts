/**
 * What the control plane logs, and files for staff, when an app's own webhook delivery fails after the
 * provider was answered (#4806): the connection, and none of the error's own words, whether the run throws
 * or reports it.
 */
import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { CONNECTOR_WEBHOOK_ROUTE, connectionId, platformActorId, scopeId, tenantId, verticalConnectorBindingKey } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { secretBoxFor } from '../src/secret-box.js';
import worker from '../src/worker.js';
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
});
afterEach(() => vi.restoreAllMocks());

/** One signed delivery through the worker's own route, answered and run to its end; every line it logged. */
async function deliver(call: () => Promise<unknown>): Promise<unknown[][]> {
  const body = JSON.stringify({ n: ulid() });
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const lines: unknown[][] = [];
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line: unknown[]) => void lines.push(line));
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`https://cp.test${CONNECTOR_WEBHOOK_ROUTE.replace(':connectionId', conn)}`, { method: 'POST', body, headers: { 'x-hub-signature-256': `sha256=${signature}` } }),
    { ...env, CONNECTOR_WEBHOOKS: 'on', CONNECTOR_CALLS: { call } } as never,
    ctx,
  );
  expect(res.status).toBe(200);
  await waitOnExecutionContext(ctx);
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

it('names the connection of a delivery whose run threw, by the failure\'s class', async () => {
  // Verified against the declaration; the read the run starts with then fails.
  const read = CloudflareScopeHost.prototype.versionConnectors;
  let reads = 0;
  vi.spyOn(CloudflareScopeHost.prototype, 'versionConnectors').mockImplementation(function (this: CloudflareScopeHost, ...args) {
    reads += 1;
    return reads === 1 ? read.apply(this, args) : Promise.reject(new Error(`no row for ${PLANTED.join(', ')}`));
  });
  const lines = await deliver(async () => ({ status: 200, body: {} }));
  expect(lines).toContainEqual(['[connector-webhook] the delivery did not run', { connectionId: conn, status: null, type: 'Error', code: null }]);
  for (const word of PLANTED) expect(shown(lines)).not.toContain(word);
  expect(await staffsRow('status none, type Error, code none')).toHaveLength(1);
});

it("names the connection and the scopes of a delivery the app's connector failed", async () => {
  const lines = await deliver(async () => ({ status: 200, body: { ok: false, refused: false, error: `could not read ${PLANTED.join(', ')}`, uses: [] } }));
  for (const word of PLANTED) expect(shown(lines)).not.toContain(word);
  expect(lines.map(([line]) => line)).toContain(JSON.stringify({ connectorWebhook: 'ran', connectionId: conn, landed: 0, failed: ['*'] }));
  expect(await staffsRow('status none, type app_failed, code none')).toHaveLength(1);
});
