import { describe, expect, it, vi } from 'vitest';
import { CONNECTOR_CALL_PATH, CONNECTOR_DESCRIBE_PATH, CONNECTOR_PROBE_PATH, connectorScriptDescription } from '@substrat-run/contracts';
import { fetchLikeOf, type FetchLike } from '@substrat-run/kernel';
import { bolagsverketCallConfig, bolagsverketEgressHosts, serveBolagsverketCall } from '../src/remote.js';
import { ACTIVE, API_BASE, CREDENTIAL, TOKEN, TOKEN_URL, fakeFetch } from './fixture.js';

/** The script's serving half (docs/rfc/connector-scripts.md). The transport is the control plane's workerd suite. */
const CONFIG = bolagsverketCallConfig({ environment: 'test', tokenUrl: TOKEN_URL, apiBase: API_BASE });
const candidate = { role: 'probe-candidate', provider: 'bolagsverket', secret: CREDENTIAL, config: CONFIG };
const serve = (body: unknown, fake = fakeFetch([{ status: 200, body: '' }], { status: 200, body: { ...TOKEN, scope: 'vardefulla-datamangder:read' } })) =>
  serveBolagsverketCall(CONNECTOR_PROBE_PATH, 'POST', body, fetchLikeOf(fake.fetch));

const CONNECTION = { id: '01J00000000000000000000001', tenantId: '01J00000000000000000000000', vertical: 'todo', provider: 'bolagsverket', externalAccountRef: null, expiresAt: null, secret: CREDENTIAL };
const SCOPE = '01J00000000000000000000002';
const OPERATION = 'crm/record-organisation-lookup';
const BINDING = { scopeId: SCOPE, operation: OPERATION, permission: 'organisation:record', options: {}, declared: {}, boundAt: '2026-11-18T09:00:00.000Z' };
/** A lookup as the control plane places it on the script: the event, the binding, the configuration, and nothing opened. */
const lookup = (organisationNumber: string) => ({
  role: 'dispatch',
  provider: 'bolagsverket',
  connection: CONNECTION,
  scopeId: SCOPE,
  binding: BINDING,
  event: {
    id: '01J0000000000000000000000E',
    type: 'bolagsverket.organisation-lookup-requested',
    schemaVersion: 1,
    occurredAt: '2026-11-18T09:00:00.000Z',
    tenantId: CONNECTION.tenantId,
    scopeId: SCOPE,
    actor: '01J0000000000000000000000A',
    entity: { entityType: 'customer', entityId: 'cust-1' },
    piiClass: 'none',
    payload: { requestId: 'req-1', organisationNumber },
  },
  state: [],
  config: CONFIG,
  opened: { cells: [], attachments: [] },
});
const callLookup = (body: unknown, fake: ReturnType<typeof fakeFetch>) => serveBolagsverketCall(CONNECTOR_CALL_PATH, 'POST', body, fetchLikeOf(fake.fetch));

describe('the Bolagsverket connector script', () => {
  it('probes a candidate, reporting each provider call as a use and writing no state', async () => {
    const answer = await serve(candidate);
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ ok: true, result: { ok: true, refused: false }, state: [] });
    expect((answer.body as { uses: unknown[] }).uses).toEqual([
      { ok: true, status: 200, durationMs: expect.any(Number) },
      { ok: true, status: 200, durationMs: expect.any(Number) },
    ]);
    expect(JSON.stringify(answer.body)).not.toContain(CREDENTIAL.clientSecret);
  });

  it.each([
    ['a malformed call', { role: 'probe-candidate' }, /not a connector call/],
    ['a vertical-defined provider', { ...candidate, provider: 'acme.docbox' }, /not a connector call/],
    ['another first-party provider', { ...candidate, provider: 'fortnox' }, /serves bolagsverket, not fortnox/],
    ['an unknown configuration key', { ...candidate, config: { ...CONFIG, region: 'eu' } }, /unknown Bolagsverket configuration: region/],
    ['an unknown environment', { ...candidate, config: { environment: 'staging' } }, /unknown Bolagsverket environment/],
  ])('refuses %s as a 400, never as a refused credential, and calls nothing', async (_, body, error) => {
    const fake = fakeFetch([]);
    const answer = await serve(body, fake);
    expect(answer).toEqual({ status: 400, body: { error: expect.stringMatching(error) } });
    expect(fake.calls).toEqual([]);
  });

  it('serves the probes on the probe path and the lookup on the call path, and nothing else', async () => {
    const bind = { role: 'bind', provider: 'bolagsverket', connection: CONNECTION, scopeId: SCOPE, options: {} };
    expect(await serve(bind)).toEqual({ status: 400, body: { error: expect.stringMatching(/bind is not served/) } });
    expect(await serve(lookup('5560000001'))).toEqual({ status: 400, body: { error: `a lookup (dispatch) is served on ${CONNECTOR_CALL_PATH}` } });
    const fake = fakeFetch([]);
    expect(await serveBolagsverketCall(CONNECTOR_CALL_PATH, 'POST', candidate, fetchLikeOf(fake.fetch))).toEqual({
      status: 400,
      body: { error: `${CONNECTOR_CALL_PATH} serves the lookup (dispatch) only` },
    });
    expect((await serveBolagsverketCall('/internal/connector-reconcile', 'POST', candidate, fetchLikeOf(fake.fetch))).status).toBe(404);
    expect((await serveBolagsverketCall(CONNECTOR_PROBE_PATH, 'GET', null, fetchLikeOf(fake.fetch))).status).toBe(405);
    expect((await serveBolagsverketCall(CONNECTOR_CALL_PATH, 'GET', null, fetchLikeOf(fake.fetch))).status).toBe(405);
    expect(fake.calls).toEqual([]);
  });

  // D-73's TEST pilot: the lookup as its own program, handed no door into the scope.
  describe('the lookup on the call path', () => {
    const landingBase = { requestId: 'req-1', subject: null, connectionId: CONNECTION.id, checkedAt: expect.any(String) };

    it('answers what it would land, through the binding\'s operation, and reports each provider call as a use', async () => {
      const fake = fakeFetch([{ status: 200, body: ACTIVE }]);
      const answer = await callLookup(lookup('556000-0001'), fake);
      expect(answer).toEqual({
        status: 200,
        body: {
          ok: true,
          result: null,
          state: [],
          uses: [expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true, status: 200 })],
          land: [{ operation: OPERATION, input: { ...landingBase, outcome: 'found', reason: null, result: expect.objectContaining({ exists: true, orgnr: '5560000001' }) } }],
        },
      });
      expect(fake.apiCalls()).toEqual([expect.objectContaining({ url: `${API_BASE}/organisationer` })]);
      expect(JSON.stringify(answer.body)).not.toContain(CREDENTIAL.clientSecret);
    });

    it('answers a refused client\'s landing on the failure, so the platform lands it before failing the call', async () => {
      const answer = await callLookup(lookup('5560000001'), fakeFetch([], { status: 401, body: { error: 'invalid_client' } }));
      expect(answer).toMatchObject({
        status: 200,
        body: { ok: false, refused: true, status: 401, origin: 'provider', land: [{ operation: OPERATION, input: { ...landingBase, outcome: 'refused', result: null } }] },
      });
    });

    it('answers no landing and calls nothing when the scope has no landing bound', async () => {
      const fake = fakeFetch([]);
      const answer = await callLookup({ ...lookup('5560000001'), binding: null }, fake);
      expect(answer).toMatchObject({ status: 200, body: { ok: false, land: [], error: expect.stringMatching(/no Bolagsverket landing is bound/) } });
      expect(fake.calls).toEqual([]);
    });

    it('enforces the binding the call carries, refusing the secret before it is sent (B16)', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const fake = fakeFetch([]);
        const answer = await callLookup({ ...lookup('5560000001'), credentialBinding: { clientSecret: { hosts: ['elsewhere.invalid'] } } }, fake);
        expect(fake.calls).toEqual([]);
        expect(answer).toMatchObject({ status: 200, body: { ok: false, land: [], error: expect.stringMatching(/refused before it was sent \(D-81\)/) } });
        expect(JSON.stringify(answer.body) + JSON.stringify(warn.mock.calls)).not.toContain(CREDENTIAL.clientSecret);
      } finally {
        warn.mockRestore();
      }
    });
  });

  it('refuses, before it is sent, a client secret a call carrying no binding would follow off its declared host (D-81)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // A clean probe carrying no binding is held to the connector's own declaration, and logs nothing.
      const clean = await serve(candidate);
      expect(clean.body).toMatchObject({ ok: true, result: { ok: true } });
      expect(warn).not.toHaveBeenCalled();

      // The token request (the client secret in its body) answered with a redirect to another host:
      // followed by hand, judged again, and refused before the secret leaves for it. A raw fetch, not the
      // fixture's bound one, so the refusal can only be the script's own.
      const sent: string[] = [];
      const raw: FetchLike = async (input) => {
        sent.push(String(input));
        return new Response(null, { status: 307, headers: { location: 'https://elsewhere.invalid/oauth2/token' } });
      };
      const answer = await serveBolagsverketCall(CONNECTOR_PROBE_PATH, 'POST', candidate, raw);
      expect(sent).toEqual([TOKEN_URL]);
      expect(answer).toEqual({
        status: 200,
        body: {
          ok: true,
          result: expect.objectContaining({ ok: false, error: expect.stringMatching(/refused before it was sent \(D-81\)/) }),
          state: [],
          uses: [expect.objectContaining({ ok: false })],
        },
      });
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]![0]);
      expect(JSON.parse(line)).toEqual({
        connector: 'credential-binding',
        provider: 'bolagsverket',
        connectionId: null,
        field: 'clientSecret',
        host: 'elsewhere.invalid',
        method: 'POST',
        hop: 'request',
        outcome: 'refused',
        admits: ['token.invalid'],
      });
      expect(line + JSON.stringify(answer.body)).not.toContain(CREDENTIAL.clientSecret);
    } finally {
      warn.mockRestore();
    }
  });

  it('declares, on a GET of the describe path, that it enforces a carried binding, and calls nothing (B16)', async () => {
    const fake = fakeFetch([]);
    const answer = await serveBolagsverketCall(CONNECTOR_DESCRIBE_PATH, 'GET', null, fetchLikeOf(fake.fetch));
    expect(answer.status).toBe(200);
    expect(connectorScriptDescription.parse(answer.body)).toEqual({ provider: 'bolagsverket', credentialBinding: true });
    expect((await serveBolagsverketCall(CONNECTOR_DESCRIBE_PATH, 'POST', candidate, fetchLikeOf(fake.fetch))).status).toBe(405);
    expect(fake.calls).toEqual([]);
  });

  it('enforces a binding the call carries: a secret bound elsewhere is refused before it is sent, as a failed use (B16)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // Within the carried binding the probe is the clean one, and nothing is logged.
      const within = await serve({ ...candidate, credentialBinding: { clientSecret: { hosts: ['token.invalid'], methods: ['POST'] } } });
      expect(within.body).toMatchObject({ ok: true, result: { ok: true } });
      expect(warn).not.toHaveBeenCalled();

      const fake = fakeFetch([]);
      const answer = await serve({ ...candidate, credentialBinding: { clientSecret: { hosts: ['elsewhere.invalid'] } } }, fake);
      expect(fake.calls).toEqual([]);
      // The probe reads the refusal as a failed token mint, exactly as it does behind the control plane's own guard.
      expect(answer).toEqual({
        status: 200,
        body: {
          ok: true,
          result: expect.objectContaining({ ok: false, error: expect.stringMatching(/may be sent only to elsewhere\.invalid.*refused before it was sent \(D-81\)/) }),
          state: [],
          uses: [expect.objectContaining({ ok: false })],
        },
      });
      expect(JSON.parse(String(warn.mock.calls[0]![0]))).toMatchObject({ connector: 'credential-binding', field: 'clientSecret', host: 'token.invalid', outcome: 'refused' });
      expect(JSON.stringify(answer.body) + JSON.stringify(warn.mock.calls)).not.toContain(CREDENTIAL.clientSecret);
    } finally {
      warn.mockRestore();
    }
  });

  it('names the token and API hosts of the environment, or of the overrides, as its egress', () => {
    expect(bolagsverketEgressHosts({})).toEqual(['portal.api.bolagsverket.se', 'gw.api.bolagsverket.se']);
    expect(bolagsverketEgressHosts({ environment: 'test' })).toEqual(['portal-accept2.api.bolagsverket.se', 'gw-accept2.api.bolagsverket.se']);
    expect(bolagsverketEgressHosts({ tokenUrl: TOKEN_URL, apiBase: API_BASE })).toEqual(['token.invalid', 'api.invalid']);
  });
});
