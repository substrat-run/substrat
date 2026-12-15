import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeSignIn } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { deliveredSignIn, deliverSignIn, SIGN_IN_BUSY, SIGN_IN_DELIVERY_DEADLINE_MS } from '../src/sign-in-record.js';

/**
 * K-67: a delivery of `substrat:auth` records the sign-in it names in the directory, which the
 * router verifies a person's token against. Only the issuer and the client are recorded.
 */
const ISSUER = 'https://auth.acme.test';
const auth = (value: unknown) => ({ key: 'substrat:auth', value: typeof value === 'string' ? value : JSON.stringify(value) });
const oidc = (over: Record<string, unknown> = {}) => auth({ mode: 'oidc', issuer: ISSUER, clientId: 'app-client', clientSecret: 'never-recorded', ...over });

describe('deliveredSignIn (K-67)', () => {
  it.each([
    ['no substrat:auth entry: the record is left alone', [{ key: 'ADMIN_EMAIL', value: 'a@acme.test' }], undefined],
    ['an oidc sign-in: its issuer and client, never the secret', [oidc()], { issuer: ISSUER, clientId: 'app-client' }],
    ['the last entry for the key, as the instance applies them', [oidc({ clientId: 'first' }), oidc()], { issuer: ISSUER, clientId: 'app-client' }],
    ['a loopback issuer over http', [oidc({ issuer: 'http://localhost:8879' })], { issuer: 'http://localhost:8879', clientId: 'app-client' }],
    ['another mode clears it', [auth({ mode: 'header' })], null],
    ['an issuer over http off loopback clears it', [oidc({ issuer: 'http://auth.acme.test' })], null],
    ['an issuer with a query clears it', [oidc({ issuer: `${ISSUER}?tenant=1` })], null],
    ['no client clears it', [oidc({ clientId: '' })], null],
    ['a value that is not JSON clears it', [auth('{')], null],
  ] as const)('%s', (_name, entries, expected) => {
    expect(deliveredSignIn(entries)).toEqual(expected);
  });
});

describe('the configure route records the sign-in it delivered (K-67)', () => {
  const staff = platformActorId.parse(ulid());
  const tA = tenantId.parse(ulid());
  const sA = scopeId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let failDelivery = false;
  let delivered = 0;
  const deadlines: (number | undefined)[] = [];
  const recorded: [string, string, ScopeSignIn | null][] = [];
  // The hold the stand-in host gives: one at a time, and what became of each.
  let held: string | null = null;
  const holds: string[] = [];
  let plane: ReturnType<typeof createControlPlaneApi>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-sign-in-record-'));
    host = new SqliteScopeHost({ dir });
    // The pure host records no sign-in (the router reading it is the hosted one): stand one in.
    Object.assign(host.admin, {
      recordScopeSignIn: async (_actor: unknown, t: string, s: string, signIn: ScopeSignIn | null, hold?: string) => {
        recorded.push([t, s, signIn]);
        if (hold !== undefined) {
          holds.push(`recorded ${hold === held}`);
          held = null;
        }
      },
      beginScopeSignIn: async () => {
        if (held !== null) return null;
        held = ulid();
        holds.push('begun');
        return held;
      },
      abandonScopeSignIn: async (_actor: unknown, _t: string, _s: string, hold: string) => {
        holds.push(`abandoned ${hold === held}`);
        held = null;
      },
    });
    const vertical = {
      configureInstance: async (_input: unknown, options?: { deadlineMs?: number }) => {
        delivered++;
        deadlines.push(options?.deadlineMs);
        if (failDelivery) throw new Error('the instance did not take it');
      },
    } as unknown as VerticalClient;
    plane = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': vertical },
    });
    await host.admin.createTenant(staff, { id: tA, slug: 'acme', name: 'Acme' });
    await host.provisionScope(staff, { tenantId: tA, scopeId: sA, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, tA, sA);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const configure = (entries: { key: string; value: string }[]) =>
    plane.request(`/tenants/${tA}/scopes/${sA}/configure`, { method: 'POST', headers, body: JSON.stringify({ entries }) });

  it('records it, and touches nothing without a sign-in or when the delivery failed', async () => {
    recorded.length = 0;
    expect((await configure([oidc()])).status).toBe(200);
    expect(recorded).toEqual([[tA, sA, { issuer: ISSUER, clientId: 'app-client' }]]);
    expect(JSON.stringify(recorded)).not.toContain('never-recorded');

    recorded.length = 0;
    expect((await configure([{ key: 'ADMIN_EMAIL', value: 'a@acme.test' }])).status).toBe(200);
    failDelivery = true;
    try {
      expect((await configure([oidc()])).status).toBeGreaterThanOrEqual(500);
    } finally {
      failDelivery = false;
    }
    expect(recorded).toEqual([]);
  });

  it('holds the scope for one delivery: another is refused with a 409 and delivers nothing', async () => {
    recorded.length = 0;
    holds.length = 0;
    deadlines.length = 0;
    expect((await configure([oidc()])).status).toBe(200);
    expect(holds).toEqual(['begun', 'recorded true']);
    // A held delivery is aborted inside its hold.
    expect(deadlines).toEqual([SIGN_IN_DELIVERY_DEADLINE_MS]);

    held = 'another delivery';
    delivered = 0;
    try {
      const refused = await configure([oidc()]);
      expect(refused.status).toBe(409);
      expect(refused.headers.get('content-type')).toContain('application/problem+json');
      expect(await refused.json()).toMatchObject({ detail: SIGN_IN_BUSY });
      expect(delivered).toBe(0);
    } finally {
      held = null;
    }
    expect(holds).toEqual(['begun', 'recorded true']);
    expect(recorded).toEqual([[tA, sA, { issuer: ISSUER, clientId: 'app-client' }]]);

    // A delivery that fails gives its hold up, and records nothing.
    failDelivery = true;
    try {
      expect((await configure([oidc()])).status).toBeGreaterThanOrEqual(500);
    } finally {
      failDelivery = false;
    }
    expect(holds).toEqual(['begun', 'recorded true', 'begun', 'abandoned true']);
    expect(recorded).toHaveLength(1);
  });
});

describe('a delivery into one version’s deployment names that version to the directory (#4134)', () => {
  it('hands it to the hold and to the record', async () => {
    const calls: unknown[][] = [];
    const admin = {
      beginScopeSignIn: async (...args: unknown[]) => (calls.push(['begin', args[4]]), 'hold'),
      recordScopeSignIn: async (...args: unknown[]) => void calls.push(['record', args[5]]),
    } as unknown as HostAdmin;
    const actor = platformActorId.parse(ulid());
    const [t, s] = [tenantId.parse(ulid()), scopeId.parse(ulid())];
    await deliverSignIn({ admin, actor }, t, s, [oidc()], async () => undefined, 'v-pushed');
    expect(calls).toEqual([['begin', 'v-pushed'], ['record', 'v-pushed']]);
  });
});
