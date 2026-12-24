import { env } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { connectionId, platformActorId, tenantId, type Connection } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox, type ScopeHost } from '@substrat-run/kernel';
import { connectionInspectorsFor, type ConnectorEnv } from '../src/connectors.js';
import { placedBind, type ConnectorScriptSpec } from '../src/connector-scripts.js';
import scriptConfig from '../../../connectors/bolagsverket/wrangler.jsonc?raw';
import { warmControlPlane } from './do-warmup.js';

/**
 * A connector run as its own script (docs/rfc/connector-scripts.md, phase 1), driven from the
 * control plane's own registry with a real scope host.
 *
 * The path is the one the test environment would run: the control plane → the router's
 * `ConnectorCalls.callScript` (the production function; the dispatch namespace stood in, see
 * `fixtures/connector-script-router.ts`) → the Bolagsverket script as its bundle → the egress worker → the
 * provider, stubbed behind it (vitest.config.ts). What it holds: the call round-trips over the
 * contract under the connector's own egress; refusals keep their meaning across the hop; the script
 * keeps nothing between calls; and with the flag off nothing of this runs. Bolagsverket's binding is
 * enforced, as every provider's is (D-81), so each probe asks the script what it declares first and
 * carries the binding (B16).
 */
const harnessBinding = (env as unknown as { CONNECTOR_HARNESS: Fetcher }).CONNECTOR_HARNESS;
type Harness = {
  dispatches: { name: string; outbound: { OUTBOUND_POLICY: Record<string, unknown> } | null }[];
  provider: { host: string; path: string; clientId: string | null; authorization: string | null }[];
};
const harness = async (path = '/state'): Promise<Harness> => (await harnessBinding.fetch(`https://harness${path}`, { method: 'POST' })).json();

const PROD_HOSTS = ['portal.api.bolagsverket.se', 'gw.api.bolagsverket.se'];
const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const conn = connectionId.parse(ulid());
const STORED = { clientId: 'stored-client', clientSecret: 'stored-secret-never-echoed' };

const host = () =>
  new CloudflareScopeHost({
    scope: env.SCOPE,
    controlPlane: env.CONTROL_PLANE,
    secretBox: webCryptoSecretBox('sb1', Uint8Array.from(atob(env.SECRET_BOX_KEY!), (ch) => ch.charCodeAt(0))),
  });
const bolagsverket = (over: Partial<ConnectorEnv>) => connectionInspectorsFor({ ...(env as unknown as ConnectorEnv), ...over })['bolagsverket']!;
const REMOTE = { REMOTE_CONNECTORS: 'bolagsverket' };
const candidate = (clientId: string) => ({ clientId, clientSecret: `${clientId}-secret` });
const connection = async (): Promise<Connection> => (await host().admin.listConnections(staff, { tenantId: t })).find((c) => c.id === conn)!;

/** The control plane's own egress: a test here must never reach it unless the flag is off. */
let inProcess: MockInstance<typeof fetch>;

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const h = host();
  await h.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
  await h.admin.createConnection(staff, { id: conn, tenantId: t, vertical: 'meridian', provider: 'bolagsverket', label: 'Bolagsverket', secret: STORED });
  inProcess = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (request.url.endsWith('/oauth2/token')) {
      return Response.json({ access_token: 'in-process', token_type: 'Bearer', expires_in: 3600, scope: 'vardefulla-datamangder:read vardefulla-datamangder:ping' });
    }
    if (request.url.endsWith('/isalive')) return new Response('', { status: 200 });
    throw new Error(`unexpected egress: ${request.method} ${request.url}`);
  });
});
beforeEach(async () => {
  inProcess.mockClear();
  await harness('/reset');
});
// Other test files share this isolate — leave `fetch` as found.
afterAll(() => inProcess.mockRestore());

describe('a connector run as its own script (docs/rfc/connector-scripts.md)', () => {
  it("probes a candidate through the router and the script, under the connector's own egress and nothing in-process", async () => {
    const probe = await bolagsverket(REMOTE).probeCandidate!(candidate('candidate-client'));
    expect(probe).toEqual({
      ok: true,
      refused: false,
      accountRef: null,
      accountLabel: null,
      facts: [
        { label: 'Environment', value: 'prod' },
        { label: 'Scopes', value: 'vardefulla-datamangder:read vardefulla-datamangder:ping' },
      ],
      error: null,
    });
    const seen = await harness();
    // The question first, admitting no host (B16), then the call carrying the binding under the connector's own egress.
    expect(seen.dispatches.map((d) => (d.outbound!.OUTBOUND_POLICY as { hosts: string[] }).hosts)).toEqual([[], PROD_HOSTS]);
    expect(seen.dispatches[1]).toEqual({
      name: 'substrat-connector-bolagsverket',
      outbound: {
        OUTBOUND_POLICY: { slug: 'substrat-connector-bolagsverket', tenant: '', hosts: PROD_HOSTS, scope: '', calls: [], stores: null, depth: 0, primary: true },
      },
    });
    expect(seen.provider.map((p) => `${p.host}${p.path}`)).toEqual([
      'portal.api.bolagsverket.se/oauth2/token',
      'gw.api.bolagsverket.se/vardefulla-datamangder/v1/isalive',
    ]);
    expect(inProcess).not.toHaveBeenCalled();
  });

  it("sends a stored connection's opened credential, records the script's uses against it, and answers no secret", async () => {
    const probe = await bolagsverket(REMOTE).probe!(host(), await connection());
    expect(probe).toMatchObject({ ok: true, refused: false });
    expect(JSON.stringify(probe)).not.toContain(STORED.clientSecret);
    const seen = await harness();
    expect((seen.dispatches[1]!.outbound!.OUTBOUND_POLICY as { tenant: string }).tenant).toBe(t);
    expect(seen.provider[0]!.clientId).toBe(STORED.clientId);
    // The two uses the script reported landed on the connection's health.
    expect((await connection()).lastOkAt).not.toBeNull();
    expect(inProcess).not.toHaveBeenCalled();
  });

  it("keeps a refusal's meaning across the hop: the tenant's credential is refused, the platform's failure is not", async () => {
    expect(await bolagsverket(REMOTE).probeCandidate!(candidate('refused-client'))).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/invalid_client/) });
    expect(await bolagsverket(REMOTE).probeCandidate!(candidate('ping-only-client'))).toMatchObject({
      ok: false,
      refused: true,
      error: expect.stringMatching(/not granted vardefulla-datamangder:read/),
    });
    // A refusal whose text runs past the display limit is still a refusal, as it is in-process.
    const long = await bolagsverket(REMOTE).probeCandidate!(candidate('long-refusal-client'));
    expect(long).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/^Bolagsverket token mint failed: client unknown: x+$/) });
    expect(long.error).toHaveLength(600);
    expect(inProcess).not.toHaveBeenCalled();
  });

  it('serves the probe in this process, through its guard, when the script cannot say it enforces the binding', async () => {
    await harness('/undeploy');
    expect(await bolagsverket(REMOTE).probeCandidate!(candidate('candidate-client'))).toMatchObject({ ok: true });
    // A control plane without the route asks nothing and calls nothing.
    expect(await bolagsverket({ ...REMOTE, CONNECTOR_CALLS: undefined }).probeCandidate!(candidate('candidate-client'))).toMatchObject({ ok: true });
    // The token mint and the ping, twice, here; the provider behind the script is never reached.
    expect(inProcess).toHaveBeenCalledTimes(4);
    expect((await harness()).provider).toEqual([]);
  });

  it('keeps no credential and no token between calls, and declares no binding to keep one in', async () => {
    await bolagsverket(REMOTE).probeCandidate!(candidate('candidate-client'));
    // A token cached from the first client would answer the second with its scopes: it is refused instead.
    expect(await bolagsverket(REMOTE).probeCandidate!(candidate('ping-only-client'))).toMatchObject({ ok: false, refused: true });
    const { provider } = await harness();
    expect(provider.filter((p) => p.path.endsWith('/oauth2/token')).map((p) => p.clientId)).toEqual(['candidate-client', 'ping-only-client']);
    expect(provider.filter((p) => p.path.endsWith('/isalive')).map((p) => p.authorization)).toEqual(['Bearer token-for-candidate-client', 'Bearer token-for-ping-only-client']);
    // What the deploy reads: a name, an entry, a date, and nothing it could store a credential in.
    const declared = JSON.parse(scriptConfig.replace(/^\s*\/\/.*$/gm, '')) as Record<string, unknown>;
    expect(Object.keys(declared).sort()).toEqual(['compatibility_date', 'main', 'name', 'observability', 'workers_dev']);
  });

  it('runs in-process, exactly as before, with the flag off', async () => {
    expect(await bolagsverket({}).probeCandidate!(candidate('candidate-client'))).toMatchObject({ ok: true });
    const real = host();
    const recorded: unknown[] = [];
    const recording = {
      admin: {
        openConnection: (...a: Parameters<typeof real.admin.openConnection>) => real.admin.openConnection(...a),
        recordConnectionUse: async (id: unknown, use: unknown) => void recorded.push([id, use]),
      },
    } as unknown as ScopeHost;
    expect(await bolagsverket({ REMOTE_CONNECTORS: 'fortnox' }).probe!(recording, await connection())).toMatchObject({ ok: true });
    // The token mint and the ping, each recorded against the connection the call was for.
    expect(recorded).toEqual([[conn, expect.objectContaining({ ok: true })], [conn, expect.objectContaining({ ok: true })]]);
    expect(inProcess).toHaveBeenCalledTimes(4);
    expect(await harness()).toMatchObject({ dispatches: [], provider: [] });
  });
});

/**
 * The `bind` role in this process (#3377, Microsoft 365's folder bind): the stored connection opened
 * and sent, the connector's normalised options answered, and each use recorded as it settles, so a
 * bind the connector refuses keeps its status and the uses it made.
 */
describe('a bind over the contract (placedBind)', () => {
  it('answers the normalised options, and a refusal reaches the caller as thrown with its uses recorded', async () => {
    const real = host();
    const recorded: unknown[] = [];
    const recording = {
      admin: {
        openConnection: (...a: Parameters<typeof real.admin.openConnection>) => real.admin.openConnection(...a),
        recordConnectionUse: async (_id: unknown, use: unknown) => void recorded.push(use),
      },
    } as unknown as ScopeHost;
    const refusal = Object.assign(new Error('no folder there'), { status: 409 });
    const seen: unknown[] = [];
    const spec: ConnectorScriptSpec = {
      provider: 'bolagsverket',
      config: () => ({ environment: 'test' }),
      hosts: () => [],
      serve: async (request, io) => {
        seen.push(request);
        await io.recordUse!({ ok: true, status: 200, durationMs: 1 });
        if (request.role === 'bind' && request.options.folder === 'missing') throw refusal;
        return { ok: true, result: { options: { folder: 'General', id: 'item-1' } }, state: [], uses: [] };
      },
    };
    const bind = placedBind(spec);
    const row = { id: conn, tenantId: t, vertical: 'meridian' };
    expect(await bind(recording, row, ulid(), { folder: 'General/' })).toEqual({ folder: 'General', id: 'item-1' });
    // The deployment's configuration rides in the call (#3377), beside the options as declared.
    expect(seen[0]).toMatchObject({ role: 'bind', connection: { id: conn, secret: STORED }, options: { folder: 'General/' }, config: { environment: 'test' } });
    await expect(bind(recording, row, ulid(), { folder: 'missing' })).rejects.toBe(refusal);
    expect(recorded).toHaveLength(2);
    // Another connection's id is never opened in its place.
    await expect(bind(recording, { ...row, id: connectionId.parse(ulid()) }, ulid(), { folder: 'General' })).rejects.toThrow();
    expect(seen).toHaveLength(2);
  });
});
