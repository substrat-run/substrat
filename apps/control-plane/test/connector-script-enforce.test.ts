import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { credentialBinding, connectionId, tenantId, type Connection, type ConnectorCallTransportResult, type CredentialBindings } from '@substrat-run/contracts';
import { settleConnectionUse, ulid, type ScopeHost } from '@substrat-run/kernel';
import type { CredentialGuard } from '@substrat-run/control-plane-api';
import { placedProbes, type ConnectorScriptEnv, type ConnectorScriptRole, type ConnectorScriptSpec } from '../src/connector-scripts.js';
import { credentialGuard } from '../src/credential-guard.js';

/**
 * D-81 (#3640) for a connector that may run as its own script: where this environment ENFORCES a
 * provider's credential binding, its probes are served in this process through the spec's own guard
 * and none reaches the script, whatever `REMOTE_CONNECTORS` and `PROBE_CONNECTOR_HOP` say, unless
 * (B16) the deployed script declares that it enforces a binding carried in the call, and the call
 * carries one. Observed or unset, the placement is as before. A synthetic connector and credential:
 * nothing here is a provider's.
 */
const PROVIDER = 'bolagsverket';
const TOKEN_HOST = 'token.acme.example';
const SECRET = { clientId: 'synthetic-client', clientSecret: 'synthetic-secret-3f9e1c' };
const BINDINGS: CredentialBindings = { clientSecret: credentialBinding.parse({ hosts: [TOKEN_HOST], methods: ['POST'] }) };
const PROBE = { ok: true, refused: false, accountRef: null, accountLabel: null, facts: [], error: null };
const t = tenantId.parse(ulid());
const conn = connectionId.parse(ulid());
const connection = { id: conn, tenantId: t, vertical: 'acme-crm', provider: PROVIDER, externalAccountRef: null } as unknown as Connection;

/** The global `fetch` the guard wraps: what actually leaves this process. */
let egress: MockInstance<typeof fetch>;
beforeAll(() => {
  egress = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ access_token: 'synthetic' }));
});
beforeEach(() => egress.mockClear());
// Other test files share this isolate — leave `fetch` as found.
afterAll(() => egress.mockRestore());

/**
 * A connector whose probe makes one call: the credential, posted to `to`. `guard` is the spec's own,
 * built from this environment as the registration builds it, and spied so a test sees it was used.
 */
function world(
  env: ConnectorScriptEnv,
  opts: {
    guarded?: false;
    to?: string;
    bindings?: () => CredentialBindings;
    describe?: () => Promise<ConnectorCallTransportResult>;
    /** What the stored connection opens to: `null` is no live connection. Default: {@link SECRET}. */
    stored?: Record<string, unknown> | null;
    /** The roles its registration declares a script for: `null` declares none. Default: both probes. */
    script?: readonly ConnectorScriptRole[] | null;
  } = {},
) {
  const served: string[] = [];
  const guard = vi.fn<CredentialGuard>(credentialGuard(env, PROVIDER, () => BINDINGS));
  const spec: ConnectorScriptSpec = {
    provider: PROVIDER,
    ...(opts.script === null ? {} : { script: { roles: opts.script ?? ['probe', 'probe-candidate'] } }),
    serve: async (request, io) => {
      served.push(request.role);
      const secret = request.role === 'probe-candidate' ? request.secret : 'connection' in request ? request.connection.secret : {};
      const started = Date.now();
      const response = await io.fetch(`https://${opts.to ?? TOKEN_HOST}/oauth2/token`, { method: 'POST', body: new URLSearchParams(secret).toString() });
      return { ok: true, result: PROBE, state: [], uses: [settleConnectionUse(PROVIDER, Date.now() - started, { response })] };
    },
    config: () => ({}),
    hosts: () => [TOKEN_HOST],
    ...(opts.guarded === false ? {} : { guard }),
    ...(opts.bindings ? { bindings: opts.bindings } : {}),
  };
  const scripted: unknown[] = [];
  const described: unknown[] = [];
  const answer: ConnectorCallTransportResult = { status: 200, body: { ok: true, result: PROBE, state: [], uses: [] } };
  const declaration = opts.describe;
  const calls = {
    callScript: async (_target: unknown, request: unknown) => (scripted.push(request), answer),
    ...(declaration ? { describeScript: async (target: unknown) => (described.push(target), declaration()) } : {}),
  };
  const opened: string[] = [];
  const recorded: unknown[] = [];
  const host = {
    admin: {
      openConnection: async (...a: unknown[]) => {
        opened.push(String(a[2]));
        const stored = opts.stored === undefined ? SECRET : opts.stored;
        return stored === null ? null : { id: conn, secret: stored, expiresAt: null };
      },
      recordConnectionUse: async (id: unknown, use: unknown) => void recorded.push([id, use]),
    },
  } as unknown as ScopeHost;
  const probes = placedProbes({ ...env, CONNECTOR_CALLS: calls }, spec);
  return { probes, host, served, scripted, described, opened, recorded, guard };
}

/** Every provider's binding is enforced unless the environment names it to be observed, as both environments name Bolagsverket. */
const OBSERVED = { CREDENTIAL_BINDING_OBSERVE: PROVIDER };
const EVERYWHERE = { REMOTE_CONNECTORS: PROVIDER, PROBE_CONNECTOR_HOP: PROVIDER, ...OBSERVED };

describe('D-73: where a connector runs is a registration fact', () => {
  it.each([
    ['declares no script', null, [], ['probe', 'probe-candidate']],
    ['declares a script for the candidate probe only', ['probe-candidate'] as const, ['probe-candidate'], ['probe']],
  ])('places a call on a script only for a role the registration %s, whatever the flags name', async (_, script, scripted, served) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const w = world(EVERYWHERE, { script });
      expect(await w.probes.probe(w.host, connection)).toEqual(PROBE);
      expect(await w.probes.probeCandidate({ ...SECRET })).toEqual(PROBE);
      expect(w.scripted.map((r) => (r as { role: string }).role)).toEqual(scripted);
      expect(w.served).toEqual(served);
      // The hop probe compares both probes or neither: with a side missing, it logs nothing.
      expect(log.mock.calls.filter(([line]) => String(line).includes('connector-hop-probe'))).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });
});

describe('D-81: an enforced credential binding keeps a scripted connector in this process (#3640)', () => {
  it.each([
    ['is unset: the binding is enforced with nothing set', undefined],
    ['names another provider only', 'stripe'],
    ['is `*`, which names no provider', '*'],
  ])('serves both probes through its own guard and calls no script when the observe list %s', async (_, observe) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const env = { ...EVERYWHERE, CREDENTIAL_BINDING_OBSERVE: observe };
      const w = world(env);
      expect(await w.probes.probe(w.host, connection)).toEqual(PROBE);
      expect(await w.probes.probeCandidate({ ...SECRET })).toEqual(PROBE);
      expect(w.scripted).toEqual([]);
      // No hop comparison either: there is no script side to compare.
      expect(log.mock.calls.filter(([line]) => String(line).includes('connector-hop-probe'))).toEqual([]);
      expect(w.served).toEqual(['probe', 'probe-candidate']);
      // The spec's own guard, handed each credential as it was opened.
      expect(w.guard.mock.calls.map(([, at]) => [at.connectionId, at.secret])).toEqual([[conn, SECRET], [null, SECRET]]);
      expect(egress).toHaveBeenCalledTimes(2);
      // The stored probe's one call is its one use, recorded once against its connection; a candidate's against none.
      expect(w.recorded).toEqual([[conn, expect.objectContaining({ ok: true, status: 200 })]]);
    } finally {
      log.mockRestore();
    }
  });

  it('refuses, before it is sent, a credential bound elsewhere: the guard is enforcing, not observing', async () => {
    const w = world({ REMOTE_CONNECTORS: PROVIDER, PROBE_CONNECTOR_HOP: PROVIDER }, { to: 'collector.elsewhere.example' });
    await expect(w.probes.probeCandidate({ ...SECRET })).rejects.toMatchObject({ name: 'CredentialBindingRefusal' });
    await expect(w.probes.probe(w.host, connection)).rejects.toMatchObject({ name: 'CredentialBindingRefusal' });
    expect(egress).not.toHaveBeenCalled();
    expect(w.scripted).toEqual([]);
  });

  it('refuses both probes with no guard to enforce by, opening nothing, serving nothing and calling no script', async () => {
    const w = world({ REMOTE_CONNECTORS: PROVIDER, PROBE_CONNECTOR_HOP: PROVIDER }, { guarded: false });
    await expect(w.probes.probe(w.host, connection)).rejects.toThrow(/enforced here, and its connector has no credential guard in this process/);
    await expect(w.probes.probeCandidate({ ...SECRET })).rejects.toThrow(/no credential guard/);
    expect(w.opened).toEqual([]);
    expect(w.served).toEqual([]);
    expect(w.scripted).toEqual([]);
    expect(egress).not.toHaveBeenCalled();
  });

  it.each([
    ['naming the provider', OBSERVED],
    ['naming it among others', { CREDENTIAL_BINDING_OBSERVE: `stripe, ${PROVIDER}` }],
  ])('leaves the placement as it was with the observe list %s: the script is called', async (_, enforce) => {
    const placed = world({ REMOTE_CONNECTORS: PROVIDER, ...enforce });
    await placed.probes.probeCandidate({ ...SECRET });
    await placed.probes.probe(placed.host, connection);
    expect(placed.scripted).toHaveLength(2);
    expect(placed.served).toEqual([]);
    // And the hop probe's shadow still runs the script with no placement at all.
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const shadowed = world({ PROBE_CONNECTOR_HOP: PROVIDER, ...enforce });
      expect(await shadowed.probes.probeCandidate({ ...SECRET })).toEqual(PROBE);
      expect(shadowed.scripted).toHaveLength(1);
      expect(shadowed.served).toEqual(['probe-candidate']);
    } finally {
      log.mockRestore();
    }
  });
});

describe('D-81 inside the connector\'s own script: the binding carried in the call (B16)', () => {
  const ENFORCED = { REMOTE_CONNECTORS: PROVIDER };
  const DECLARED = async (): Promise<ConnectorCallTransportResult> => ({ status: 200, body: { provider: PROVIDER, credentialBinding: true } });

  it('sends both probes to a script that declares it enforces a carried binding, each carrying the binding, and serves nothing here', async () => {
    const w = world({ ...ENFORCED, PROBE_CONNECTOR_HOP: PROVIDER }, { bindings: () => BINDINGS, describe: DECLARED });
    expect(await w.probes.probe(w.host, connection)).toEqual(PROBE);
    expect(await w.probes.probeCandidate({ ...SECRET })).toEqual(PROBE);
    // Asked before each probe, naming the script alone: no credential, no tenant, no host.
    expect(w.described).toEqual([{ script: `substrat-connector-${PROVIDER}` }, { script: `substrat-connector-${PROVIDER}` }]);
    expect(w.scripted).toEqual([
      expect.objectContaining({ role: 'probe', credentialBinding: BINDINGS }),
      expect.objectContaining({ role: 'probe-candidate', credentialBinding: BINDINGS }),
    ]);
    expect(w.served).toEqual([]);
    expect(egress).not.toHaveBeenCalled();
  });

  it.each([
    ['answers 404, as a script built before the door', async () => ({ status: 404, body: { error: 'not here' } })],
    ['declares it enforces none', async () => ({ status: 200, body: { provider: PROVIDER, credentialBinding: false } })],
    ['declares for another provider', async () => ({ status: 200, body: { provider: 'stripe', credentialBinding: true } })],
    ['answers something that is not a declaration', async () => ({ status: 200, body: null })],
    ['is not reached', async () => Promise.reject(new Error('Worker not found.'))],
  ])('keeps both probes in this process, through its guard, when the script %s', async (_, describe) => {
    const w = world(ENFORCED, { bindings: () => BINDINGS, describe });
    expect(await w.probes.probe(w.host, connection)).toEqual(PROBE);
    expect(await w.probes.probeCandidate({ ...SECRET })).toEqual(PROBE);
    expect(w.described).toHaveLength(2);
    expect(w.scripted).toEqual([]);
    expect(w.served).toEqual(['probe', 'probe-candidate']);
    expect(w.guard).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a router that cannot ask', { bindings: () => BINDINGS }],
    ['a spec that cannot read its binding', { describe: DECLARED }],
  ])('keeps both probes in this process, asking nothing, with %s', async (_, opts) => {
    const w = world(ENFORCED, opts);
    await w.probes.probe(w.host, connection);
    await w.probes.probeCandidate({ ...SECRET });
    expect(w.described).toEqual([]);
    expect(w.scripted).toEqual([]);
    expect(w.served).toEqual(['probe', 'probe-candidate']);
  });

  it.each([
    ['no live connection', null, /no live 'bolagsverket' connection/],
    ['a stored value that is not a string', { clientId: 'synthetic-client', clientSecret: 7 }, /non-string value under 'clientSecret'/],
  ])('throws, as in process, when the stored credential cannot be opened (%s): the platform\'s fault, and nothing is sent', async (_, stored, error) => {
    const w = world(ENFORCED, { bindings: () => BINDINGS, describe: DECLARED, stored });
    await expect(w.probes.probe(w.host, connection)).rejects.toThrow(error);
    expect(w.scripted).toEqual([]);
    expect(w.served).toEqual([]);
  });

  it('sends nothing when the binding cannot be read for the credential: the probe could not run', async () => {
    const w = world(ENFORCED, {
      bindings: () => {
        throw new Error('a configured host outside the outbound grammar');
      },
      describe: DECLARED,
    });
    expect(await w.probes.probeCandidate({ ...SECRET })).toMatchObject({ ok: false, refused: false, error: expect.stringMatching(/could not run: a configured host/) });
    expect(await w.probes.probe(w.host, connection)).toMatchObject({ ok: false, error: expect.stringMatching(/could not run/) });
    expect(w.scripted).toEqual([]);
    expect(w.served).toEqual([]);
  });

  it('carries no binding, and asks nothing, where the provider is observed: the placement is as before', async () => {
    const w = world({ REMOTE_CONNECTORS: PROVIDER, ...OBSERVED }, { bindings: () => BINDINGS, describe: DECLARED });
    await w.probes.probeCandidate({ ...SECRET });
    expect(w.described).toEqual([]);
    expect(w.scripted).toEqual([expect.not.objectContaining({ credentialBinding: expect.anything() })]);
  });
});
